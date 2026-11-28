import { useEffect, useState } from "react";
import type { CSSProperties } from "react";
import type { GrokBotIconName } from "../../lib/grok-bot/types";
import {
  getCachedLucideSvg,
  getFallbackInnerSvg,
  loadLucideIcon,
} from "../../lib/icons/iconRegistry";

export interface GrokBotIconProps {
  name: GrokBotIconName;
  size?: number;
  strokeWidth?: number;
  className?: string;
  style?: CSSProperties;
}

export function GrokBotIcon({
  name,
  size = 16,
  strokeWidth = 1.75,
  className,
  style,
}: GrokBotIconProps) {
  const [resolved, setResolved] = useState<{
    name: GrokBotIconName;
    innerHtml: string;
    source: "cdn" | "cache" | "fallback";
  }>(() => {
    const cached = getCachedLucideSvg(name);
    if (cached) {
      return { name, innerHtml: cached, source: "cache" };
    }
    return { name, innerHtml: getFallbackInnerSvg(name), source: "fallback" };
  });

  useEffect(() => {
    const cached = getCachedLucideSvg(name);
    if (cached) {
      setResolved({ name, innerHtml: cached, source: "cache" });
      return;
    }

    setResolved({
      name,
      innerHtml: getFallbackInnerSvg(name),
      source: "fallback",
    });

    let active = true;
    void loadLucideIcon(name).then((result) => {
      if (!active) return;
      setResolved({ name, innerHtml: result.innerHtml, source: result.source });
    });

    return () => {
      active = false;
    };
  }, [name]);

  const innerHtml =
    resolved.name === name ? resolved.innerHtml : getFallbackInnerSvg(name);
  const source = resolved.name === name ? resolved.source : "fallback";

  return (
    <svg
      aria-hidden="true"
      className={className}
      dangerouslySetInnerHTML={{ __html: innerHtml }}
      data-grok-bot-icon={name}
      data-icon-source={source}
      fill="none"
      focusable="false"
      height={size}
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth={strokeWidth}
      style={{ flexShrink: 0, ...style }}
      viewBox="0 0 24 24"
      width={size}
    />
  );
}

export default GrokBotIcon;
