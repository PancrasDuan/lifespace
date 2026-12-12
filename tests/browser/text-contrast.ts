import { expect, type Locator } from '@playwright/test'

// These text samples sit on solid surfaces, sometimes with translucent label fills.
export async function expectTextContrast(samples: Locator, placeholder = false) {
  await expect(samples.first()).toBeVisible()
  const results = await samples.evaluateAll((elements, placeholder) => {
    function channels(color: string) {
      return color.match(/[\d.]+/g)!.map(Number)
    }
    function luminance(rgb: number[]) {
      const [r, g, b] = rgb.map(value => value / 255)
        .map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
      return 0.2126 * r + 0.7152 * g + 0.0722 * b
    }
    return elements.map(element => {
      const style = getComputedStyle(element, placeholder ? '::placeholder' : null)
      const layers: number[][] = []
      for (let node: Element | null = element; node; node = node.parentElement) {
        const layer = channels(getComputedStyle(node).backgroundColor)
        layers.unshift(layer)
        if ((layer[3] ?? 1) === 1) break
      }
      const background = layers.reduce((base, layer) =>
        base.map((value, i) => value + (layer[i] - value) * (layer[3] ?? 1)), [255, 255, 255])
      const color = channels(style.color)
      const alpha = (color[3] ?? 1) * Number(style.opacity)
      const ink = luminance(background.map((value, i) => value + (color[i] - value) * alpha))
      const paper = luminance(background)
      return { tag: element.tagName, color: style.color, ratio: (Math.max(ink, paper) + 0.05) / (Math.min(ink, paper) + 0.05) }
    })
  }, placeholder)
  for (const { tag, color, ratio } of results) expect(ratio, `${tag} ${color}`).toBeGreaterThanOrEqual(4.5)
}
