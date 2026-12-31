import { createContext } from 'react'

/** Set around cards shown away from their chat, so a key press never approves one unseen. */
export const Quiet = createContext(false)
