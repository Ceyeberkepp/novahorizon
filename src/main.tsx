import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import HorizonApp from './horizon/HorizonApp.tsx';
import { NOVA_HORIZON_LOGO } from './horizon/logo.ts';

// Nova Horizon is its own instance: the suite entrance is the root of this
// app, separate from the NovaCloud infrastructure console. The approved
// logo concept A artwork doubles as the favicon / PWA icon.
const icon = document.createElement('link');
icon.rel = 'icon';
icon.href = NOVA_HORIZON_LOGO;
document.head.appendChild(icon);
const appleIcon = document.createElement('link');
appleIcon.rel = 'apple-touch-icon';
appleIcon.href = NOVA_HORIZON_LOGO;
document.head.appendChild(appleIcon);

const rootElement = document.getElementById('root');
if (!rootElement) throw new Error('Nova Horizon root element is missing');

createRoot(rootElement).render(
  <StrictMode>
    <HorizonApp />
  </StrictMode>,
);
