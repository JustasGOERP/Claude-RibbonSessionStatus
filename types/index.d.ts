/** Clock milliseconds of the main thread's last request to the model (0 = none yet). */
export type LastAt = number

declare module 'claude-code' {
  interface PluginState {
    'usage-band': { lastAt: LastAt }
  }
}
