import { createContext, createMemo, useContext, type Accessor, type ParentProps } from "solid-js"
import { defaultConfig, type MarkdownStyle } from "../config"

const MarkdownContext = createContext<Accessor<MarkdownStyle>>(() => defaultConfig.markdownStyle)

export function MarkdownProvider(props: ParentProps<{ style: MarkdownStyle }>) {
  const style = createMemo(() => props.style)
  return <MarkdownContext.Provider value={style}>{props.children}</MarkdownContext.Provider>
}

export function useMarkdownPreference() {
  return useContext(MarkdownContext)
}
