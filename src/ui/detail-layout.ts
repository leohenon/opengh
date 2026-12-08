import { defaultConfig, type PageWidth } from "../config"

export const READING_WIDTH = 120

// Keep the same centered column even when a detail page has a sidebar.
export function detailContentWidth(layout: PageWidth = defaultConfig.pageWidth): number | "100%" {
  return layout === "centered" ? READING_WIDTH : "100%"
}
