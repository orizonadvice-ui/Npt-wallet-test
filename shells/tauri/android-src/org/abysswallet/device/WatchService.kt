package org.abysswallet.device

import android.app.ActivityManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.TrafficStats
import android.util.Log
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.net.HttpURLConnection
import java.net.InetSocketAddress
import java.net.Proxy
import java.net.URL
import java.util.concurrent.atomic.AtomicBoolean
import org.json.JSONObject

/**
 * Tells the person that a payment may have arrived, while the app is closed.
 * No push service, of Google's or anyone's: every half hour or so Android
 * runs this for a moment. It asks the wallet's own node for the public
 * messages of the blocks since last time, all of them, and looks here, on the
 * phone, for one that carries a mark of this wallet's addresses. The node
 * learns no address. The wallet stays locked: the marks are public numbers
 * and open nothing, so it cannot say how much came, nor be quite sure.
 */
class WatchService : JobService() {

    private val stopped = AtomicBoolean(false)

    override fun onStartJob(params: JobParameters): Boolean {
        stopped.set(false)
        Thread {
            try {
                look(this) { stopped.get() }
            } catch (e: Exception) {
                // Offline, or Orbot is off: the next run looks at the same blocks.
                Log.i(TAG, "not looked: ${e.javaClass.simpleName}")
            }
            jobFinished(params, false)
        }.start()
        return true
    }

    override fun onStopJob(params: JobParameters): Boolean {
        stopped.set(true)
        return false
    }

    companion object {
        private const val TAG = "AbyssWatch"
        private const val JOB = 7301
        private const val NOTICE = 7302
        private const val CHANNEL = "payments"
        private const val EVERY_MS = 30 * 60 * 1000L
        private const val AT_ONCE = 40
        private const val MOST = 32 shl 20
        private const val NODE = "node"
        private const val MARKS = "marks"
        private const val HEIGHT = "height"
        private val MARK = Regex("\"0x([0-9a-f]{32})")

        private fun store(context: Context) = context.getSharedPreferences("watch", Context.MODE_PRIVATE)

        fun isOn(context: Context) = store(context).contains(NODE)

        /** Look from `height` on for `marks` (32 hex digits each: purpose, receiver), asking `node`. */
        fun keep(context: Context, node: String, marks: List<String>, height: Long) {
            store(context).edit()
                .putString(NODE, node)
                .putString(MARKS, marks.joinToString(" "))
                .putLong(HEIGHT, height)
                .apply()
            val scheduler = context.getSystemService(JobScheduler::class.java)
            if (scheduler.getPendingJob(JOB) != null) return
            scheduler.schedule(
                JobInfo.Builder(JOB, ComponentName(context, WatchService::class.java))
                    .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
                    .setPeriodic(EVERY_MS)
                    .setPersisted(true)
                    .build(),
            )
        }

        fun forget(context: Context) {
            store(context).edit().clear().apply()
            context.getSystemService(JobScheduler::class.java).cancel(JOB)
        }

        fun look(context: Context, stop: () -> Boolean) {
            val kept = store(context)
            val node = kept.getString(NODE, null) ?: return
            val marks = kept.getString(MARKS, "").orEmpty().split(' ').filter { it.isNotEmpty() }.toSet()
            val tor = context.getSharedPreferences("device", Context.MODE_PRIVATE).getBoolean("tor", false)
            if (marks.isEmpty() || (URL(node).host.endsWith(".onion") && !tor)) return
            val from = kept.getLong(HEIGHT, 0)
            val tip = JSONObject(ask(node, tor, "chain_height", "")).getJSONObject("result").getLong("height")
            if (from <= 0 || tip <= from) return
            var found = false
            var height = from
            while (height < tip && height < from + AT_ONCE && !stop()) {
                val messages = ask(node, tor, "archival_getBlockAnnouncements", (height + 1).toString())
                if (!messages.contains("\"announcements\"")) return
                found = found || MARK.findAll(messages).any { it.groupValues[1] in marks }
                height++
            }
            // The app may have opened, looked further and kept its own height meanwhile.
            if (kept.getLong(HEIGHT, 0) == from) kept.edit().putLong(HEIGHT, height).apply()
            Log.i(TAG, "looked at blocks ${from + 1} to $height: ${if (found) "found" else "nothing"}")
            if (found && !inFront()) tell(context)
        }

        private fun ask(node: String, tor: Boolean, method: String, params: String): String {
            TrafficStats.setThreadStatsTag(JOB)
            val proxy = if (tor) Proxy(Proxy.Type.SOCKS, InetSocketAddress.createUnresolved("127.0.0.1", 9050)) else Proxy.NO_PROXY
            val connection = URL(node).openConnection(proxy) as HttpURLConnection
            try {
                connection.connectTimeout = 30_000
                connection.readTimeout = 60_000
                connection.instanceFollowRedirects = false
                connection.requestMethod = "POST"
                connection.doOutput = true
                connection.setRequestProperty("content-type", "application/json")
                connection.outputStream.use {
                    it.write("""{"jsonrpc":"2.0","id":1,"method":"$method","params":[$params]}""".toByteArray())
                }
                return connection.inputStream.use { stream ->
                    // A node cannot fill the phone's memory: past this, the answer is no answer.
                    val answer = ByteArrayOutputStream()
                    val piece = ByteArray(1 shl 16)
                    while (true) {
                        val n = stream.read(piece)
                        if (n < 0) break
                        answer.write(piece, 0, n)
                        if (answer.size() > MOST) throw IOException("answer too long")
                    }
                    answer.toString("UTF-8")
                }
            } finally {
                connection.disconnect()
            }
        }

        private fun inFront(): Boolean {
            val state = ActivityManager.RunningAppProcessInfo()
            ActivityManager.getMyMemoryState(state)
            return state.importance == ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND
        }

        /** Says nothing of the amount: a notice shows on a locked screen. */
        private fun tell(context: Context) {
            val notices = context.getSystemService(NotificationManager::class.java)
            val french = context.resources.configuration.locales[0].language == "fr"
            notices.createNotificationChannel(
                NotificationChannel(CHANNEL, if (french) "Paiements reçus" else "Payments received", NotificationManager.IMPORTANCE_DEFAULT),
            )
            val open = Intent(Intent.ACTION_MAIN)
                .setClassName(context, "${context.packageName}.MainActivity")
                .addCategory(Intent.CATEGORY_LAUNCHER)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            val mark = context.resources.getIdentifier("notice_mark", "drawable", context.packageName)
            notices.notify(
                NOTICE,
                Notification.Builder(context, CHANNEL)
                    .setSmallIcon(if (mark != 0) mark else android.R.drawable.stat_notify_more)
                    .setContentTitle(if (french) "Un paiement est peut-être arrivé" else "A payment may have arrived")
                    .setContentText(if (french) "Ouvrez Abyss pour le voir." else "Open Abyss to see it.")
                    .setContentIntent(PendingIntent.getActivity(context, 0, open, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT))
                    .setAutoCancel(true)
                    .build(),
            )
        }
    }
}
