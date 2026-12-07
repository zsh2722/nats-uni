/**
 * 轻量异步队列，为 Subscription 与 status() 提供标准 AsyncIterable 消费能力。
 */
export class AsyncQueue<T> implements AsyncIterableIterator<T> {
  private readonly items: T[] = []
  private readonly waiters: Array<{
    resolve: (result: IteratorResult<T>) => void
    reject: (err: Error) => void
  }> = []
  private done = false
  private error: Error | null = null

  get pending(): number {
    return this.items.length
  }

  get isClosed(): boolean {
    return this.done
  }

  push(item: T): void {
    if (this.done) return
    const waiter = this.waiters.shift()
    if (waiter) {
      waiter.resolve({ value: item, done: false })
      return
    }
    this.items.push(item)
  }

  close(err?: Error): void {
    if (this.done) return
    this.done = true
    if (err) {
      this.error = err
    }
    while (this.waiters.length > 0) {
      const waiter = this.waiters.shift()!
      if (this.error && this.items.length === 0) {
        waiter.reject(this.error)
      } else {
        waiter.resolve({ value: undefined as unknown as T, done: true })
      }
    }
  }

  next(): Promise<IteratorResult<T>> {
    if (this.items.length > 0) {
      const item = this.items.shift()!
      return Promise.resolve({ value: item, done: false })
    }
    if (this.done) {
      if (this.error) {
        const err = this.error
        this.error = null
        return Promise.reject(err)
      }
      return Promise.resolve({ value: undefined as unknown as T, done: true })
    }
    return new Promise<IteratorResult<T>>((resolve, reject) => {
      this.waiters.push({ resolve, reject })
    })
  }

  return(): Promise<IteratorResult<T>> {
    this.close()
    return Promise.resolve({ value: undefined as unknown as T, done: true })
  }

  [Symbol.asyncIterator](): AsyncIterableIterator<T> {
    return this
  }
}
