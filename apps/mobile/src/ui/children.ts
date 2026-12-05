import {
  Children,
  cloneElement,
  Fragment,
  isValidElement,
  type ReactElement,
  type ReactNode,
} from "react";

/** The rows in `children`, with fragments opened up so each row gets its separator. */
export function flatten(children: ReactNode, prefix = ""): ReactElement[] {
  return Children.toArray(children).flatMap((child) => {
    if (!isValidElement<{ children?: ReactNode }>(child)) return [];
    const key = prefix + String(child.key);
    return child.type === Fragment
      ? flatten(child.props.children, key)
      : [cloneElement(child, { key })];
  });
}
