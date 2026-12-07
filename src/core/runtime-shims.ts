import { MiniAppURL } from './runtime-url'

export { MiniAppURL } from './runtime-url'

type AbortListener = ((event: { type: 'abort'; target: MiniAppAbortSignal }) => void) | {
  handleEvent(event: { type: 'abort'; target: MiniAppAbortSignal }): void
}

/**
 * 面向缺失 AbortSignal 的非标准运行时提供的轻量标准实现。
 */
export class MiniAppAbortSignal {
  aborted = false
  reason: unknown = undefined
  onabort: ((event: { type: 'abort'; target: MiniAppAbortSignal }) => void) | null = null
  private listeners = new Map<AbortListener, boolean>()

  addEventListener(
    type: string,
    listener: AbortListener | null,
    options?: boolean | { once?: boolean }
  ): void {
    if (type !== 'abort' || !listener) return
    const once = typeof options === 'object' ? Boolean(options?.once) : false
    this.listeners.set(listener, once)
  }

  removeEventListener(type: string, listener: AbortListener | null): void {
    if (type !== 'abort' || !listener) return
    this.listeners.delete(listener)
  }

  _triggerAbort(reason?: unknown): void {
    if (this.aborted) return
    this.aborted = true
    this.reason = reason ?? new Error('The operation was aborted')
    const event = { type: 'abort' as const, target: this }
    this.onabort?.(event)
    for (const [listener, once] of Array.from(this.listeners.entries())) {
      if (once) {
        this.listeners.delete(listener)
      }
      if (typeof listener === 'function') {
        listener(event)
      } else {
        listener.handleEvent(event)
      }
    }
  }
}

/**
 * 面向缺失 AbortController 的非标准运行时提供的轻量标准实现。
 */
export class MiniAppAbortController {
  readonly signal = new MiniAppAbortSignal()

  abort(reason?: unknown): void {
    this.signal._triggerAbort(reason)
  }
}

const g = globalThis as Record<string, unknown>

const nativeUrl = typeof g['URL'] === 'function' ? (g['URL'] as typeof globalThis.URL) : undefined
const nativeAbortController =
  typeof g['AbortController'] === 'function'
    ? (g['AbortController'] as typeof globalThis.AbortController)
    : undefined
const nativeQueueMicrotask =
  typeof g['queueMicrotask'] === 'function'
    ? (g['queueMicrotask'] as (callback: VoidFunction) => void)
    : undefined

export const StandardURL: typeof globalThis.URL =
  nativeUrl ?? (MiniAppURL as unknown as typeof globalThis.URL)

export const StandardAbortController: typeof globalThis.AbortController =
  nativeAbortController ?? (MiniAppAbortController as unknown as typeof globalThis.AbortController)

export const standardQueueMicrotask: (callback: VoidFunction) => void =
  nativeQueueMicrotask
    ? (callback: VoidFunction) => nativeQueueMicrotask.call(globalThis, callback)
    : (callback: VoidFunction) => {
        void Promise.resolve().then(callback)
      }
