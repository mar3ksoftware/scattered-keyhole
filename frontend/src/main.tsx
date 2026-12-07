import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './lib/insecure-crypto'; // HTTP fallback for crypto.subtle / randomUUID
import './index.css';
import { App } from './App';

const root = document.getElementById('root');
if (root === null) throw new Error('Root element not found');

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
