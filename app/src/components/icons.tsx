/** Ikoner som inline-SVG (rundade linjer, ärver textfärg). */
import type { JSX } from 'preact';

type P = JSX.SVGAttributes<SVGSVGElement> & { size?: number };
const base = (size = 22, rest: P = {}) => ({
  width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
  'stroke-width': 1.9, 'stroke-linecap': 'round' as const, 'stroke-linejoin': 'round' as const, 'aria-hidden': true, ...rest,
});
const mk = (children: JSX.Element) => ({ size, ...rest }: P) => <svg {...base(size, rest)}>{children}</svg>;

export const IconHome = mk(<><path d="M3 10.5 12 3l9 7.5" /><path d="M5 9.5V20a1 1 0 0 0 1 1h4v-6h4v6h4a1 1 0 0 0 1-1V9.5" /></>);
export const IconRoute = mk(<><circle cx="6" cy="19" r="2.2" /><circle cx="18" cy="5" r="2.2" /><path d="M8.2 19H15a3.5 3.5 0 0 0 0-7H9a3.5 3.5 0 0 1 0-7h6.8" /></>);
export const IconGauge = mk(<><path d="M4.9 18a9 9 0 1 1 14.2 0" /><path d="m12 13 4-4" /><circle cx="12" cy="13" r="1.3" /></>);
export const IconDoc = mk(<><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" /><path d="M14 3v5h5M9 13h6M9 17h4" /></>);
export const IconGear = mk(<><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" /></>);
export const IconBriefcase = mk(<><rect x="3" y="7" width="18" height="13" rx="2.5" /><path d="M8.5 7V5.5A1.5 1.5 0 0 1 10 4h4a1.5 1.5 0 0 1 1.5 1.5V7M3 12.5h18" /></>);
export const IconUser = mk(<><circle cx="12" cy="8" r="3.6" /><path d="M5 20a7 7 0 0 1 14 0" /></>);
export const IconChevronRight = mk(<path d="m9 6 6 6-6 6" />);
export const IconGrip = mk(<>{[6, 12, 18].flatMap((y) => [9, 15].map((x) => <circle key={`${x}-${y}`} cx={x} cy={y} r="1.3" fill="currentColor" stroke="none" />))}</>);
export const IconChevronLeft = mk(<path d="m15 6-6 6 6 6" />);
export const IconCheck = mk(<path d="m5 12.5 4.5 4.5L19 7" />);
export const IconWifi = mk(<><path d="M2 8.8a15 15 0 0 1 20 0M5.5 12.4a10 10 0 0 1 13 0M9 15.9a5 5 0 0 1 6 0" /><circle cx="12" cy="19.3" r="1" /></>);
export const IconWifiOff = mk(<><path d="m3 3 18 18M9 15.9a5 5 0 0 1 6 0M5.5 12.4a10 10 0 0 1 4-2.2M14.8 10.3a10 10 0 0 1 3.7 2.1M2 8.8a15 15 0 0 1 4.4-2.8M10.7 5.1A15 15 0 0 1 22 8.8" /><circle cx="12" cy="19.3" r="1" /></>);
export const IconSync = mk(<><path d="M20 11a8 8 0 0 0-14.7-4.4L4 8" /><path d="M4 3v5h5M4 13a8 8 0 0 0 14.7 4.4L20 16" /><path d="M20 21v-5h-5" /></>);
export const IconSatellite = mk(<><path d="m13 7 4 4M6.5 13.5l4 4M9 11l4 4M14.5 5.5l2-2 4 4-2 2M3.5 14.5l2-2 4 4-2 2" /><path d="M16 18a4 4 0 0 0 2-2M16 21a7 7 0 0 0 5-5" /></>);
export const IconShield = mk(<><path d="M12 3 4.5 6v5.5c0 4.6 3.2 8.4 7.5 9.5 4.3-1.1 7.5-4.9 7.5-9.5V6z" /><path d="m9 12 2 2 4-4" /></>);
export const IconDownload = mk(<><path d="M12 4v11M7 10.5l5 5 5-5M5 20h14" /></>);
export const IconUpload = mk(<><path d="M12 15V3M7 8l5-5 5 5" /><path d="M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4" /></>);
export const IconPin = mk(<><path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11z" /><circle cx="12" cy="10" r="2.3" /></>);
export const IconClock = mk(<><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V12l3 2" /></>);
export const IconSpeed = mk(<><path d="M5 17a8 8 0 1 1 14 0" /><path d="m12 13 3.5-3" /></>);
export const IconBluetooth = mk(<path d="m7 7 10 10-5 4V3l5 4L7 17" />);
export const IconGlobe = mk(<><circle cx="12" cy="12" r="8.5" /><path d="M3.5 12h17M12 3.5c2.4 2.3 3.6 5.1 3.6 8.5s-1.2 6.2-3.6 8.5c-2.4-2.3-3.6-5.1-3.6-8.5s1.2-6.2 3.6-8.5z" /></>);
export const IconTrash = mk(<><path d="M4 7h16M9.5 7V4.5h5V7" /><path d="M6 7l1 12.5a1.5 1.5 0 0 0 1.5 1.5h7a1.5 1.5 0 0 0 1.5-1.5L18 7" /><path d="M10 11v6M14 11v6" /></>);
export const IconPlus = mk(<path d="M12 5v14M5 12h14" />);
export const IconHistory = mk(<><path d="M3.5 12a8.5 8.5 0 1 0 2.6-6.1L3.5 8.5" /><path d="M3.5 3.5v5h5M12 8v4.5l3 1.8" /></>);
export const IconAlert = mk(<><path d="M12 4 2.8 19.5h18.4z" /><path d="M12 10v4.5M12 17.2v.1" /></>);
export const IconLogout = mk(<><path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3M10 16l-4-4 4-4M6 12h10" /></>);
export const IconFileSheet = mk(<><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" /><path d="M14 3v5h5M8.5 12h7M8.5 15.5h7M12 12v7" /></>);
export const IconCar = mk(<><path d="M5 16.5V12l1.8-4.6A2 2 0 0 1 8.7 6h6.6a2 2 0 0 1 1.9 1.4L19 12v4.5" /><path d="M3.5 12h17v4.5a1 1 0 0 1-1 1h-15a1 1 0 0 1-1-1z" /><circle cx="7.5" cy="14.8" r=".9" /><circle cx="16.5" cy="14.8" r=".9" /><path d="M6 17.5V19M18 17.5V19" /></>);
export const IconDatabase = mk(<><ellipse cx="12" cy="5.5" rx="7.5" ry="2.8" /><path d="M4.5 5.5v13c0 1.5 3.4 2.8 7.5 2.8s7.5-1.3 7.5-2.8v-13M4.5 12c0 1.5 3.4 2.8 7.5 2.8s7.5-1.3 7.5-2.8" /></>);
export const IconPower = mk(<><path d="M12 3v8" /><path d="M6.3 6.7a8 8 0 1 0 11.4 0" /></>);
export const IconShare = mk(<><circle cx="18" cy="5.5" r="2.5" /><circle cx="6" cy="12" r="2.5" /><circle cx="18" cy="18.5" r="2.5" /><path d="m8.2 10.8 7.6-4.1M8.2 13.2l7.6 4.1" /></>);
/** GPS-mottagare: sikte med mittpunkt (som "min position" i kartappar). */
export const IconGpsReceiver = mk(<><circle cx="12" cy="12" r="6.5" /><circle cx="12" cy="12" r="2.2" fill="currentColor" stroke="none" /><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3" /></>);
export const IconBell = mk(<><path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15z" /><path d="M10 20.5a2 2 0 0 0 4 0" /></>);
export const IconSearch = mk(<><circle cx="11" cy="11" r="6.5" /><path d="m16 16 4.5 4.5" /></>);
export const IconTarget = mk(<><circle cx="12" cy="12" r="7" /><circle cx="12" cy="12" r="2.5" /><path d="M12 2v3M12 19v3M2 12h3M19 12h3" /></>);
/** Betalstation (portal över vägen). */
export const IconToll = mk(<><path d="M4 21V5M20 21V5M4 7h16" /><rect x="8" y="9" width="8" height="4" rx="1" /><path d="M10 21l.7-5M14 21l-.7-5" /></>);
export const IconBattery = mk(<><rect x="3" y="7.5" width="16" height="9" rx="2.2" /><path d="M21 11v2" /><path d="M6.5 10.5v3M9.5 10.5v3" /></>);
