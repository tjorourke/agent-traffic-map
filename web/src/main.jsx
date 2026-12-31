import { createRoot } from 'react-dom/client'
import App from './App.jsx'
import '@fontsource-variable/inter'
import '@fontsource-variable/jetbrains-mono'
import './styles.css'
import './skins.css'
import './motion.css'
import './glass.css'
import './shell.css'
import { followAccessibility } from './glass.js'

// This app is the stage of the home page: Replay, the Exploded view and the finance
// story, drawn inside that page under its header. Opened by itself, an old link to
// it goes to the home page, which opens the same thing. ?embed=1 is for the tests.
const q = new URLSearchParams(window.location.search)
if (window.parent === window && !q.has('embed')) {
  q.delete('skin')
  window.location.replace(`./${q.size ? `?${q}` : ''}${window.location.hash}`)
} else {
  followAccessibility()
  // The home page switches accessibility mode; it is kept in the browser, so this hears of it.
  window.addEventListener('storage', followAccessibility)
  createRoot(document.getElementById('root')).render(<App />)
}
