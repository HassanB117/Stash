import type { ButtonHTMLAttributes, Ref } from "react";
import { X } from "lucide-react";
import { cx, sortCx } from "@/utils/cx";

type CloseButtonSize = "2xs" | "xs" | "sm" | "md";

export interface CloseButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> {
  size?: CloseButtonSize;
  "aria-label": string;
  ref?: Ref<HTMLButtonElement>;
}

const styles = sortCx({
  base: [
    "inline-flex shrink-0 items-center justify-center rounded-full",
    "bg-background-tertiary-default text-foreground-icon-secondary",
    "select-none cursor-pointer transition-colors duration-150 ease",
    "hover:text-text-primary",
    "outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-border-focus-ring",
  ].join(" "),
  container: { "2xs": "size-4", xs: "size-5", sm: "size-6", md: "size-8" },
  glyph: { "2xs": 10, xs: 13, sm: 16, md: 20 },
});

export function CloseButton({ size = "xs", className, type = "button", ref, ...props }: CloseButtonProps) {
  return (
    <button ref={ref} type={type} className={cx(styles.base, styles.container[size], className)} {...props}>
      <X size={styles.glyph[size]} aria-hidden />
    </button>
  );
}
