import type { ParentProps } from "solid-js"
import type { PageWidth } from "../../config"
import { detailContentWidth } from "../detail-layout"

export function ReadingColumn(props: ParentProps<{ id: string; pageWidth?: PageWidth }>) {
  return (
    <box
      id={props.id}
      width="100%"
      maxWidth={detailContentWidth(props.pageWidth)}
      alignSelf="center"
      minWidth={0}
      flexGrow={1}
      flexShrink={0}
      flexDirection="column"
    >
      {props.children}
    </box>
  )
}
