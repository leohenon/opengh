import { TextAttributes } from "@opentui/core"
import { fitText } from "../format"
import { useIcons } from "../icon-style"
import { iconPrefix } from "../icons"
import { mouseClick } from "../mouse"
import { useTheme } from "../theme"
import { ListLine } from "./list-line"

export function BranchButton(props: { id?: string; branch: string; enabled: boolean; interactive: boolean; onOpen?: () => void }) {
  const { colors } = useTheme()
  const icons = useIcons()
  const label = () => `${iconPrefix(icons().branch)}${props.branch}`
  return (
    <box
      id={props.id ?? "branch-dropdown"}
      flexGrow={1}
      flexBasis={0}
      maxWidth={Bun.stringWidth(label()) + 2}
      minWidth={0}
      flexDirection="row"
      overflow="hidden"
      {...mouseClick(
        () => props.onOpen?.(),
        () => props.interactive && props.enabled && Boolean(props.onOpen),
      )}
    >
      <box flexGrow={1} flexBasis={0} minWidth={0}>
        <ListLine fg={props.enabled ? colors.blue : colors.muted} attributes={TextAttributes.BOLD}>
          {(width) => fitText(label(), width)}
        </ListLine>
      </box>
      <text flexShrink={0} fg={colors.muted}>
        {" ▾"}
      </text>
    </box>
  )
}
