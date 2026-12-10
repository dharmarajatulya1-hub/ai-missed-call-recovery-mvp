import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { setNonce } from 'get-nonce';
import { CFG } from './lib/auth';
import './index.css';
import { Root } from './App';

// Radix (dialogs, sheets) adds small <style> tags for scroll lock; the CSP allows them only with this nonce.
if (CFG.nonce) setNonce(CFG.nonce);
const saved = localStorage.getItem('svaraa_theme');
document.documentElement.classList.toggle('dark', saved ? saved === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches);

createRoot(document.getElementById('root')!).render(<StrictMode><Root /></StrictMode>);
