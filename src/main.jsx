import { render } from 'preact'
import App from './app.jsx'
import './styles/base.css'
import './styles/auth.css'
import './styles/shell.css'
import './styles/pages.css'
import './styles/call.css'
import './styles/transfer.css'

render(<App />, document.getElementById('app'))
