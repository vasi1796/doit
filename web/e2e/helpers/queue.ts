import type { Page } from '@playwright/test'

export async function rejectNextOperation(page: Page, type: string) {
  await page.evaluate(operationType => {
    const add = IDBObjectStore.prototype.add
    IDBObjectStore.prototype.add = function (value, key) {
      if (this.name === 'syncQueue' && value.operationType === operationType) {
        IDBObjectStore.prototype.add = add
        throw new DOMException('Queue full', 'QuotaExceededError')
      }
      return add.call(this, value, key)
    }
  }, type)
}
