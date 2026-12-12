import type { Locator, Page } from '@playwright/test'

export function taskDate(form: Page | Locator, label: string) {
  return form.getByRole('button', { name: `选择${label}`, exact: true })
}

export async function setTaskDate(page: Page, form: Page | Locator, label: string, value: string) {
  await taskDate(form, label).click()
  const calendar = page.getByRole('dialog', { name: `选择${label}`, exact: true })
  await calendar.getByLabel('输入日期', { exact: true }).fill(value)
  await calendar.getByRole('button', { name: '确认日期', exact: true }).click()
}
