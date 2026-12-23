import '@mantine/core/styles.css';
import '@mantine/notifications/styles.css';
import './global.css';

import { MantineProvider } from '@mantine/core';
import { Notifications } from '@mantine/notifications';
import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';

import { App } from './App';
import { ErrorBoundary } from './components/ErrorBoundary';
import { FailureScreen } from './components/FailureScreen';
import { OpenElsewhere } from './components/OpenElsewhere';
import { Starting } from './components/Starting';
import { captureInstallPrompt } from './app/install';
import { installNativeBehaviour, NATIVE } from './app/platform';
import { AppProvider } from './app/AppContext';
import { createServices, TorUnusableError, type Services } from './app/services';
import { followSystemBars } from './app/systemBars';
import { browserWindowOwner } from './app/windowOwner';
import { theme } from './theme';

function Root() {
  // One window holds the wallet. Nothing is opened, not the database and not
  // the wallet core, until it is known that this is the one.
  const [owner] = useState(browserWindowOwner);
  const [where, setWhere] = useState<'asking' | 'elsewhere' | 'here'>('asking');
  const [services, setServices] = useState<Services | null>(null);
  const [failure, setFailure] = useState<{ said: string; error: string; tor?: boolean } | null>(null);
  useEffect(() => {
    void owner.acquire().then((mine) => setWhere(mine ? 'here' : 'elsewhere'));
  }, [owner]);
  useEffect(() => {
    if (where !== 'here') return;
    // In a browser the wallet engine needs shared memory, which a page has
    // only when it is cross-origin isolated. Without it the engine cannot
    // start, and saying so in words beats the engine's own error.
    if (!NATIVE && (!self.crossOriginIsolated || typeof SharedArrayBuffer === 'undefined')) {
      setFailure({
        said: 'This browser does not give the page the shared memory the wallet needs. Reload the page; if that does not help, use another browser or the desktop app. Nothing on this device was changed.',
        error: 'The page is not cross-origin isolated, so SharedArrayBuffer is not available.',
      });
      return;
    }
    createServices(owner).then(
      (s) => {
        owner.beforeRelease = () => s.accounts.lock();
        // Start again from nothing. The reload finds the wallet in the other
        // window and says so, with no state of this one left behind.
        owner.afterRelease = () => window.location.reload();
        setServices(s);
      },
      (e) => e instanceof TorUnusableError ? setFailure({ said: 'Tor is on, but it cannot be used on this phone now. Reload to try again, or go on without Tor: the node then sees your internet address.', error: e.message, tor: true }) : setFailure({ said: 'Reload the page. If the app still does not start, copy the details and report the problem.', error: (e as Error).message }),
    );
  }, [where, owner]);
  if (where === 'elsewhere') return <OpenElsewhere owner={owner} onHere={() => setWhere('here')} />;
  if (failure) return <FailureScreen title="Abyss could not start" said={failure.said} error={failure.error} withoutTor={failure.tor} />;
  if (!services) return <Starting />;
  return (
    <AppProvider services={services}>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </AppProvider>
  );
}

// Before the first render: Chrome may fire the install event immediately.
captureInstallPrompt();
// In the desktop app: links to the system's browser, no reload or print.
installNativeBehaviour();
// In the Android app: the page kept clear of the phone's system bars.
followSystemBars();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <MantineProvider theme={theme} defaultColorScheme="auto">
      <Notifications position="top-center" />
      <ErrorBoundary>
        <Root />
      </ErrorBoundary>
    </MantineProvider>
  </StrictMode>,
);
