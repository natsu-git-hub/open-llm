import Svg, { Circle, Path, Rect } from 'react-native-svg';

export type IconName =
  | 'menu' | 'edit' | 'chevronDown' | 'chevronRight' | 'chevronLeft' | 'arrowUp' | 'search'
  | 'star' | 'check' | 'gear' | 'lock' | 'copy' | 'refresh' | 'bars' | 'sun' | 'plus' | 'trash' | 'chat' | 'close' | 'sort'
  | 'file' | 'tool' | 'globe' | 'code' | 'spark' | 'share' | 'download' | 'image' | 'warn' | 'expand';

type Props = { name: IconName; size?: number; color: string; fill?: string; strokeWidth?: number };

export function Icon({ name, size = 22, color, fill = 'none', strokeWidth = 1.9 }: Props) {
  const p = { stroke: color, strokeWidth, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, fill: 'none' };
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      {name === 'menu' && <Path {...p} d="M4 7h16M4 12h10M4 17h16" />}
      {name === 'edit' && (
        <>
          <Path {...p} d="M12 20h9" />
          <Path {...p} d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" />
        </>
      )}
      {name === 'chevronDown' && <Path {...p} d="m6 9 6 6 6-6" />}
      {name === 'chevronRight' && <Path {...p} d="m9 6 6 6-6 6" />}
      {name === 'chevronLeft' && <Path {...p} d="m15 6-6 6 6 6" />}
      {name === 'arrowUp' && <Path {...p} d="M12 19V5M5 12l7-7 7 7" />}
      {name === 'search' && (
        <>
          <Circle {...p} cx="11" cy="11" r="7" />
          <Path {...p} d="m20 20-3.5-3.5" />
        </>
      )}
      {name === 'star' && (
        <Path {...p} fill={fill} d="m12 3 2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9Z" />
      )}
      {name === 'check' && <Path {...p} d="m5 12 5 5 9-10" />}
      {name === 'gear' && (
        <>
          <Circle {...p} cx="12" cy="12" r="3" />
          <Path
            {...p}
            d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z"
          />
        </>
      )}
      {name === 'lock' && (
        <>
          <Rect {...p} x="5" y="11" width="14" height="10" rx="2" />
          <Path {...p} d="M8 11V7a4 4 0 0 1 8 0v4" />
        </>
      )}
      {name === 'copy' && (
        <>
          <Rect {...p} x="9" y="9" width="12" height="12" rx="2" />
          <Path {...p} d="M5 15V5a2 2 0 0 1 2-2h8" />
        </>
      )}
      {name === 'refresh' && <Path {...p} d="M3 12a9 9 0 0 1 15.5-6.2L21 8M21 3v5h-5M21 12a9 9 0 0 1-15.5 6.2L3 16M3 21v-5h5" />}
      {name === 'bars' && <Path {...p} d="M4 18v-3M9 18V11M14 18V7M19 18V4" />}
      {name === 'sun' && (
        <>
          <Path {...p} d="M12 3v2M12 19v2M5 12H3M21 12h-2M6.3 6.3 4.9 4.9M19.1 19.1l-1.4-1.4M6.3 17.7l-1.4 1.4M19.1 4.9l-1.4 1.4" />
          <Circle {...p} cx="12" cy="12" r="4" />
        </>
      )}
      {name === 'plus' && <Path {...p} d="M12 5v14M5 12h14" />}
      {name === 'trash' && <Path {...p} d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" />}
      {name === 'chat' && <Path {...p} d="M21 12a8 8 0 0 1-11.8 7L4 20l1-4.6A8 8 0 1 1 21 12Z" />}
      {name === 'sort' && <Path {...p} d="M7 4v16M3 16l4 4 4-4M17 20V4M13 8l4-4 4 4" />}
      {name === 'close' && <Path {...p} d="M6 6l12 12M18 6 6 18" />}
      {name === 'file' && (
        <>
          <Path {...p} d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z" />
          <Path {...p} d="M14 3v5h5M9 13h6M9 17h4" />
        </>
      )}
      {name === 'tool' && (
        <Path {...p} d="M14.7 6.3a4 4 0 0 0-5.4 5.2L4 16.8V20h3.2l5.3-5.3a4 4 0 0 0 5.2-5.4l-2.5 2.5-2.6-.6-.6-2.6Z" />
      )}
      {name === 'globe' && (
        <>
          <Circle {...p} cx="12" cy="12" r="9" />
          <Path {...p} d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" />
        </>
      )}
      {name === 'code' && <Path {...p} d="m8 8-4 4 4 4M16 8l4 4-4 4M13.5 5l-3 14" />}
      {name === 'spark' && <Path {...p} d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5 18 18M18 6l-2.5 2.5M8.5 15.5 6 18" />}
      {name === 'share' && <Path {...p} d="M12 15V3M8 7l4-4 4 4M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7" />}
      {name === 'download' && <Path {...p} d="M12 3v12M8 11l4 4 4-4M5 21h14" />}
      {name === 'image' && (
        <>
          <Rect {...p} x="3" y="4" width="18" height="16" rx="2" />
          <Circle {...p} cx="9" cy="10" r="1.6" />
          <Path {...p} d="m21 16-5-5-9 9" />
        </>
      )}
      {name === 'warn' && <Path {...p} d="M12 4 2.5 20h19ZM12 10v4M12 17.2v.1" />}
      {name === 'expand' && <Path {...p} d="M14 4h6v6M10 20H4v-6M20 4l-7 7M4 20l7-7" />}
    </Svg>
  );
}

/** Small progress ring used for the context meter. */
export function Ring({ pct, size = 14, color, track, stroke = 2.5 }: { pct: number; size?: number; color: string; track: string; stroke?: number }) {
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const v = Math.max(0, Math.min(1, pct));
  const dash = v > 0 ? Math.max(c * v, 1.2) : 0;
  return (
    <Svg width={size} height={size}>
      <Circle cx={size / 2} cy={size / 2} r={r} stroke={track} strokeWidth={stroke} fill="none" />
      {dash > 0 && (
        <Circle
          cx={size / 2} cy={size / 2} r={r} stroke={color} strokeWidth={stroke} fill="none"
          strokeDasharray={`${dash} ${c}`} strokeLinecap="round"
          transform={`rotate(-90 ${size / 2} ${size / 2})`}
        />
      )}
    </Svg>
  );
}
