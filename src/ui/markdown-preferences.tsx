import { createContext, createMemo, useContext, type Accessor, type ParentProps } from "solid-js"
import { defaultConfig, type MarkdownStyle } from "../config"

const MarkdownContext = createContext<Accessor<MarkdownStyle>>(() => defaultConfig.markdownStyle)

const MarkdownImagesContext = createContext<Accessor<boolean>>(() => true)

export function MarkdownProvider(props: ParentProps<{ style: MarkdownStyle; renderImages?: boolean }>) {
  const style = createMemo(() => props.style)
  return (
    <MarkdownContext.Provider value={style}>
      <MarkdownImagesContext.Provider value={() => props.renderImages !== false}>{props.children}</MarkdownImagesContext.Provider>
    </MarkdownContext.Provider>
  )
}

export function useMarkdownPreference() {
  return useContext(MarkdownContext)
}

export function useMarkdownImages() {
  return useContext(MarkdownImagesContext)
}
