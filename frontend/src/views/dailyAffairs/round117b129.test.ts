import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const read = (p: string) => readFileSync(new URL(`./${p}`, import.meta.url), 'utf8')
const DLG = read('InvoiceTransferDialog.vue')
const API = read('../../api/knowledge-base/index.ts')

test('R129-1 转移弹窗优先展示当前所选行销售方，不被 count>1 隐藏', () => {
  assert.match(DLG, /selectedSellerKeys/)
  assert.match(DLG, /sellerOptions = computed/)
  assert.ok(DLG.indexOf('selectedSellerKeys') < DLG.indexOf('filter((s) => s.count > 1)'))
  assert.match(DLG, /同销售方全迁：\{\{ s\.label \}\}（共 \{\{ s\.count \}\} 张）/)
  assert.match(DLG, /rowSellerKey/)
})

test('R129-2 提交 payload 明确携带 transfer_mode / source_category / seller_name', () => {
  assert.match(DLG, /transfer_mode:/)
  assert.match(DLG, /source_category: props\.sourceCategory/)
  assert.match(DLG, /seller_name:/)
  assert.match(API, /transfer_mode\?: 'single' \| 'same_seller'/)
  assert.match(API, /source_category\?: string/)
  assert.match(API, /seller_name\?: string/)
})

test('R129-3 成功提示使用后端返回的实际迁移总票数与文件数', () => {
  assert.match(DLG, /data\.invoices/)
  assert.match(DLG, /data\.files/)
})
