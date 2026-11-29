// Pictures and embeds from the web are not loaded unless the notes folder allows them: the server sends that rule
// with the page (a content security policy; `content_policy` in crates/margin-server/src/lib.rs). When a note asks
// for one and it is held back, the browser reports it here, and a message says so once, with where to allow them.
import { toast, ui, useStore } from './store'

/** Say, once per start, that something from the web was not loaded. Returns the function that stops listening. */
export function watchBlockedContent(): () => void {
  let told = false
  const on = (e: SecurityPolicyViolationEvent) => {
    if (told || useStore.getState().remoteContent) return
    if (!/^(img|media|frame)-src/.test(e.effectiveDirective || e.violatedDirective) || !/^https?:/i.test(e.blockedURI)) return
    told = true
    toast('A picture or embed from the web was not loaded. Allow them in Settings → Files & data.', { label: 'Settings', run: () => ui({ prefs: true }) })
  }
  document.addEventListener('securitypolicyviolation', on)
  return () => document.removeEventListener('securitypolicyviolation', on)
}
