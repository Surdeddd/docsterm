import '../fonts'
import '@xterm/xterm/css/xterm.css'
import '../style.css'
import './page.css'
import { mount } from 'svelte'
import App from './App.svelte'

const target = document.getElementById('app')
if (target) mount(App, { target })
