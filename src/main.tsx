import { createRoot } from 'react-dom/client';
import { App } from './App';
import { useStore } from './store';
import './styles.css';

if (import.meta.env.DEV) (window as unknown as { boxart: typeof useStore }).boxart = useStore;

// The Box Art MCP server drives the app in headless Chrome through this interface.
if (new URLSearchParams(location.search).has('automation')) void import('./automation').then((m) => m.installAutomation());

createRoot(document.getElementById('root')!).render(<App />);
