import '../fonts'
import '@xterm/xterm/css/xterm.css'
import '../style.css'
import './page.css'
import { createApp } from 'vue'
import { pageLocale } from '../page'
import { App } from './app'
import { getVueStrings } from './strings'

document.title = getVueStrings(pageLocale()).documentTitle
createApp(App).mount('#app')
