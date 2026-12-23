// Fingerprint unlock in the Android app, in the place passkeys have in a
// browser: a web view has no WebAuthn. A random secret is sealed under a key
// of the phone's secure hardware that works only right after a fingerprint
// or face, and that Android erases when a new one is enrolled. The secret
// wraps the wallet's content key exactly as a passkey's does, so the account
// record keeps its shape: `credentialId` names the key, `prfSalt` holds the
// sealed secret.

import { fromBase64 } from '../backend/native/bridge';
import * as device from '../backend/native/appClient';
import type { PasskeyEnrolment, PasskeyProvider } from './passkey';

export class AndroidBiometrics implements PasskeyProvider {
  supported(): Promise<boolean> {
    return device.biometricAvailable().catch(() => false);
  }

  async enrol(): Promise<PasskeyEnrolment> {
    const credentialId = crypto.randomUUID();
    const { secret, sealed } = await device.biometricSeal(credentialId);
    return { credentialId, prfSalt: sealed, secret: fromBase64(secret) };
  }

  async secret(credentialId: string, sealed: string): Promise<Uint8Array> {
    return fromBase64(await device.biometricOpen(credentialId, sealed));
  }

  forget(credentialId: string): Promise<void> {
    return device.biometricForget(credentialId);
  }
}
