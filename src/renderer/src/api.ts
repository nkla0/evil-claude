import type { Api } from '@shared/types'

declare global {
  interface Window { api?: Api }
}

export let api: Api
export let isMock = false
export function setApi(next: Api, mock: boolean): void {
  api = next
  isMock = mock
}
