import { createRoot } from 'react-dom/client';
import App from './App';
import '@xyflow/react/dist/style.css';
import '@fontsource-variable/manrope';
import '@fontsource-variable/space-grotesk';
import '@fontsource-variable/geist-mono';
import './style.css';

createRoot(document.getElementById('root')).render(<App />);
