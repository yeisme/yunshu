import { forwardRef } from "react";
import type { LucideIcon, LucideProps } from "lucide-react";

/**
 * 云枢手账 · 24 unit nib drawings. The outline carries meaning at 16px,
 * the tint is a separate brush stroke, and hairlines are optional at 20–24px.
 * Same prop contract as the product's semantic registry and custom pickers.
 */
function pen(name: string, ink: string, wash?: string, hatch?: string): LucideIcon {
  const Drawing = forwardRef<SVGSVGElement, LucideProps>(function InkDrawing({
    size = 24, color = "currentColor", strokeWidth = 1.8, absoluteStrokeWidth, nonScalingStroke,
    className, children, ...props
  }, ref) {
    const vectorEffect = absoluteStrokeWidth || nonScalingStroke ? "non-scaling-stroke" : undefined;
    return <svg ref={ref} xmlns="http://www.w3.org/2000/svg" width={size} height={size} viewBox="0 0 24 24"
      className={className ? "ys-ink " + className : "ys-ink"} data-ink={name}
      fill="none" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round"
      aria-hidden={props["aria-label"] || props["aria-labelledby"] || props.role === "img" ? undefined : true} {...props}>
      {wash && <path d={wash} fill={color} fillOpacity=".13" stroke="none" />}
      <path d={ink} vectorEffect={vectorEffect} />
      {hatch && <path d={hatch} strokeWidth=".95" opacity=".78" />}
      {children}
    </svg>;
  });
  Drawing.displayName = "Ink" + name;
  return Drawing;
}

// Books and instruments on the desk.
export const Journal = pen("journal",
  "M6 3.3Q10.2 2.4 18.2 2.4Q20.1 2.4 19.9 4.5L19.2 17Q19.2 18.2 17.4 18.1L6.3 18Q3.7 18 3.9 20.1L4.4 5.3Q4.5 3.7 6 3.3ZM4 20Q4.1 21.5 6.8 21.4L19.5 21M7.7 3.4L7.1 17.8M10.7 7.8L16.5 7.4M11 10.6L14.9 10.4",
  "M6 4L19 2L18 17L5 18Z","M5.6 5L5 14M9 19.7L16.8 19.5M18.4 18.6L18.8 20.6");
export const BookOpen = pen("book",
  "M12.2 5.4Q8.5 2.6 2.5 4L2.8 18.1Q7.2 16.8 12.3 20Q16 17.3 21.3 17.7L21.7 3.6Q15 3 12.2 5.4L12.3 20M5 7.7Q6.8 7.2 9.4 8.4M15 8Q16.7 7 19 7.1",
  "M12 6Q10 5 3 5L3 17L12 19Z","M4.8 10.4L9 11M4.8 13.1L7.7 13.6M14.7 10.7L18.9 10.1");
export const ReceiptText = pen("receipt",
  "M4.5 3Q4.9 2.1 7 3.9L9.5 2.3L12 3.8L14.6 2L17 3.6L19.5 2.4L19.8 20.9L17 19.6L14.7 21.7L12 20.1L9.8 21.5L7 19.9L4.1 21.4Q4.6 12.6 4.5 3ZM8 8L16.4 7.6M8 11.4L12.8 11.2M7.8 15.3L16 15M16 11L16.3 11",
  "M4 14L18 12.8L19 19.3L5 20Z","M6 5.5L5.7 17.2");
export const Receipt = ReceiptText;
export const Wallet = pen("wallet",
  "M3 7.8Q2 6.3 4.9 5.3L15.6 2.5Q17.4 2.1 17.8 6.5M3 7.3Q3.8 8 6 7.7L19.2 6.6Q20.5 6.6 20.6 8.4L20.9 11.5M20.8 16.4L20.7 18.9Q20.8 20.5 18.9 20.6L5.2 21.2Q3 21 3 19.1L2.8 7M21.6 11.3L16.7 11.5Q13.8 11.6 14 14.2Q14.1 16.5 17.5 16.4L21.5 16.2ZM17.2 14L17.5 14",
  "M3 8L20 6L20 12L14 12L14 16L20 17L20 19L4 21Z","M6 9.7L11 9.4M5.2 18.7L9.4 18.4");
export const WalletCards = Wallet;
export const TrendingUp = pen("rise",
  "M2.6 17.8Q6.3 14 9.1 10.6L12.7 14L21.2 4.7M14.7 5.5L21.4 4.2L21.2 10.6",
  "M3 20L9 13L12 17L20 9L20 19Z","M7 17.2L7 20M10 15L10.3 19.6M13.4 17L13.3 19.4M16.4 14L16.4 19M19.5 11.7L19.3 19");
export const TrendingDown = pen("fall","M2.8 6Q6 9 9.3 13.6L13.4 10L21.3 18.3M15 17.9L21.3 18.7L21 12.3","M3 8L9 16L13 12L19 19L3 20Z","M4 12L4.1 19M7 15L7 19M10 17L10 19M13 15L13 19");
const binding = "M3.1 6.4Q3 4.3 5.4 4.6L18.6 4Q21 4 20.8 6.2L21 9M7.4 2L7.5 6.4M16 1.8L15.9 6.2M3.5 9.5L20.6 9";
export const CalendarDays = pen("dates",binding+"M3.2 6.7L3.4 19Q3.4 21.2 6.5 21L18 20.6Q21 20.8 21 18.4L20.8 8M7.5 13.2L8 13.3M12 13L12.4 13M16.8 12.9L17 13M7.5 17L8 16.9M12 16.9L12.4 16.8","M3 4L21 3L21 8L3 10Z");
export const CalendarClock = pen("schedule",binding+"M3.2 6.4L3.4 19Q3.4 21 6.8 21L9.5 20.9M21 9L21 10.4M17 11.9C9.9 11.8 10.9 22.1 17 21.9C23.7 21.8 23.3 11.8 17 11.9ZM16.9 14.4L17 17.3L18.9 18.3M6.5 13L9.5 12.9","M3 4L21 3L21 8L3 10Z");
export const Calendar = CalendarDays;
export const Compass = pen("compass",
  "M11.2 2.8C-1 3.6-.4 22.2 12.4 21.5C25.2 21.2 24 1.7 11.2 2.8ZM16.7 7.1L13.7 13.5L7.6 16.9L10.4 10.6Z",
  "M16.7 7L13.7 13.6L10.4 10.8Z","M10.6 10.9L13.5 13.6M5.4 12L4 12M12 19L12 20M19 12L20 12M11.7 5L11.7 4");
export const KeyRound = pen("key",
  "M10.7 11.4C7.4 4.5 17.7-.4 20.8 5.8C23.6 11.4 18.5 15.3 14.2 14.1L11.8 16.4L9.5 16.6L9.1 19.2L6.7 19.2L5.4 21.4L2.3 21.5L2.8 18.5ZM16.7 6.8Q15.5 8.6 17.5 8.8Q19.2 7 16.7 6.8Z",
  "M11.9 11.3C14.8 17.2 22.7 10.7 21 6Q19 14 11 10Z","M4.6 18.6L10.6 13.4");
export const Settings2 = pen("dial",
  "M11.9 6.9C5 7.3 4.7 17.5 12.2 17.2C19 17.7 19.3 6.5 11.9 6.9ZM12.1 12L15.5 8.2M12 2L12 4.1M5.2 4.3L6.7 6M2.4 10.4L4.5 10.7M3.9 17.6L5.5 16.5M20.9 17.4L19 16.2M21.7 10L19.6 10.5M18.6 4L17.4 5.7M9 21.2L15.1 21",
  "M8 10Q12 16 17 11C18 19 5 19 8 10Z");
export const SlidersHorizontal = pen("sliders","M2 6L6 5.8M10 5.8L21.4 5.6M2 12.6L13.4 12.2M18 12L22 12M2.2 19.3L8.1 19M12.6 18.9L21.5 18.5M8.2 3.5C5 3.4 5 8.3 8.1 8.2C11 8 11 3.4 8.2 3.5ZM15.8 10C12.8 10 13 14.5 16 14.4C19.1 14.1 18.6 9.8 15.8 10ZM10.6 16.7C7.5 16.6 7.3 21.4 10.6 21.2C13.2 21.3 13.5 16.7 10.6 16.7Z");
export const LayoutGrid = pen("tiles","M3 3.5L9.6 3L9.4 10L3.1 10ZM14.2 3.3L20.8 3.1L21 9.7L14 10ZM3.3 14L9.7 13.7L9.5 20.6L3 21ZM14.4 13.7L21 13.5L20.8 20.4L14 20.6Z","M3 4L10 3V10H3ZM14 14H21V20H14Z");
export const Archive = pen("archive","M2 4.5L21.7 3.9L21.8 8L2.3 8.4ZM4 8.4L4.6 20.6L19.9 20L20.4 8M9 12L15 11.8L15 14L9 14.2Z","M3 4H21V8H3Z","M6.8 18L10.4 18M17 17.8L18.1 16.4");
export const Keyboard = pen("keyboard","M3.3 5.4L20.3 4.9Q22.2 4.8 22 7L22.1 17.8Q22 19 20 19L3.4 19.2Q2 19 2 17L1.9 7Q2 5.4 3.3 5.4ZM5 9H5.3M8.5 9H8.9M12 8.8H12.3M15.8 8.8H16M19 8.7H19.2M5.6 12H5.9M9.2 12H9.5M12.7 11.9H13M16.4 11.9H16.7M7.5 15.4L16.6 15.2","M2 16L22 15V19L2 20Z");
export const Palette = pen("palette","M3 15C-1.6 4.2 16.5-3 21 7.5C23.3 12.9 20.4 16.4 16.8 15.4C12.5 14 17.3 19.4 13.2 21C9.1 22.5 4.6 19.1 3 15ZM7.3 9L7.6 9.4M11.8 6.8L12.2 7.1M16.5 8.1L17.1 8.5M7.2 13.4L7.8 13.7","M3 12Q6 21 15 17Q15 22 9 21Q4 19 3 12Z","M9 16C8 18 11 19 11.2 17C11 15.4 9 15 9 16Z");
export const Smartphone = pen("phone","M6 4Q6.2 2 8 2.1L16 1.9Q18.6 1.9 18.4 4.2L18.8 19.7Q18.8 21.8 16.5 21.8L8 22Q5.8 22 5.9 19ZM10 5.1L14.1 5M11.5 18.7L13 18.6","M6 17L19 16V22H6Z");
export const Users = pen("people","M8.7 3.3C3.1 4 4.2 12.3 9 11.5C14.4 11.2 13.8 3 8.7 3.3ZM2 20Q2.6 13.8 9 13.8Q15.6 13.7 15.4 20ZM15 4C19.5 4.4 20.6 10 16.2 11.2M17.5 14Q21.8 14.5 22 19.2L18.8 19.3","M3 19Q3 15 10 14Q14 14 15 20Z");

// Status marks and handwritten annotations.
const ring = "M11.8 2.8C-.6 3.3-.4 22 12.5 21.4C24.9 21.2 24.4 2 11.8 2.8Z";
export const Check = pen("check","M4.6 12.8Q7.8 15.4 9.5 18Q14.8 10.6 20.8 5.5",undefined,"M5.7 12.4L9.2 16.1");
export const CircleCheck = pen("checked",ring+"M7.3 12L10.8 15.3Q14.6 10.6 17.8 8.4","M4 13Q5 18 12 19.5L19 17Q14 24 6.5 20Z","M5 8.4L6.7 6.5M16.6 18L18 16.5");
export const CheckCircle = CircleCheck;
export const CheckCircle2 = CircleCheck;
export const Clock = pen("clock",ring+"M11.6 6.5L12 12.4L16.4 14.5",undefined,"M5.1 12H6M18.2 11.8H19M12.1 18V19");
export const ClockAlert = pen("wait","M16.6 20C9.8 24.6.8 19.4 2.6 10.2C4 1.9 16-.3 20.5 7.8Q21.4 9.6 21.1 11.6M11.6 6.1L11.7 12L15.4 14.3M20.6 14.7L20.4 18.2M20.3 21L20.3 21.2","M11.5 5.5Q16.7 5.3 18.5 9.5L15.6 14L11.8 11Z");
export const TriangleAlert = pen("attention","M10.6 4.5Q12.2 2 13.8 4.8L21.5 18Q23 20.9 19.8 20.7L4.1 21Q.8 21 2.6 17.8ZM12 9L12.1 13.5M12 17L12.1 17.3","M2 18L21 16L22 20L3 21Z");
export const CircleX = pen("crossed",ring+"M9 9L15.2 15.1M15 8.7L8.6 15.5");
export const CircleDashed = pen("empty","M10 2.7Q13 2.1 15 3M18 4.6Q20 6.1 21 9M21.6 12Q21.5 15 20 17M17.4 19.6Q15 21.8 12 21.7M8.8 21Q6 20 4.7 18M3 15Q2 12 2.7 10M3.6 7Q5 4.6 6.9 3.7");
export const Info = pen("info",ring+"M10 11L12 10.8L11.8 16.7M10.1 17L14 16.8M11.8 7.1L12 7.4");
export const X = pen("close","M5.6 5.9Q11.1 11.1 18.3 18.5M18.7 5.4Q13.3 11.4 5.2 18.9");
export const Plus = pen("plus","M3.3 12.4Q10.2 11.7 20.8 11.6M11.8 3.5Q11.6 12 12.4 20.4");
export const Minus = pen("minus","M4 12.4Q12 11.6 20.1 11.8");
export const ArrowUpRight = pen("open","M5.2 18.9Q11.2 12 19.1 5.4M7.6 5.4Q14 5.4 19.2 5L18.9 16.9");
export const ChevronRight = pen("next","M9 5.9Q12.1 9.4 15.6 12L9.4 18.7");
export const ChevronLeft = pen("previous","M15 5.5Q12.5 8.6 8.5 12.2L14.9 18.6");
export const ChevronDown = pen("expand","M5.8 9.3Q9.5 12.5 12.1 15.1L18.6 8.6");
export const ChevronUp = pen("collapse","M5.5 15L12 8.4Q15.7 12 18.6 14.8");
export const Search = pen("search","M9.9 3.1C.3 3.7.6 18.4 10.6 17.9C21.1 17.3 19.6 2.1 9.9 3.1ZM15.5 15.9L21.4 21.6","M5 14Q15 16.6 16 7Q20 14 12 17Z","M6.2 9.5Q6.6 6.9 9 6.5M17.5 16.2L21 19.6");
export const Eye = pen("eye","M1.9 12Q10.8-2 22.2 11.9Q11.8 26 1.9 12ZM11.7 8.9C7.8 9.2 7.9 15.4 12 15.3C16.5 15.3 16.1 8.5 11.7 8.9Z","M10 12L14.8 10Q16.9 14 12 15Z");
export const EyeOff = pen("hidden","M3 3L21.2 21.4M7.9 6Q15 2.8 22 11.8L19.1 15.1M4.5 8.8L2 12.3Q8.6 21 16 18M9 10Q7.4 16 13.7 15");
export const ListFilter = pen("filter","M2.7 5.8Q10.5 5 21.2 5.3M6.1 12.1L18.1 11.7M10.2 18.3L14.3 18");
export const Filter = pen("funnel","M2.7 4.5L21.2 3.8L14.2 12L14 18.5L10.2 21L10 12.5Z","M4 5L20 4L16 10L8 10Z");
export const PenLine = pen("pen","M4 15L15.7 3.3Q17.1 1.8 19.2 4L20.7 5.7Q22 7 20.4 8.3L8.2 19.5L2.6 21.1ZM14.3 5.4L18.7 9.5M4.3 15.5L8.4 19.4M12.2 21Q17 20.5 21.5 20.8","M6 17L16 6L19 9L8 19Z","M7 15L14.3 7.5");
export const Pencil = PenLine;
export const Download = pen("download","M11.7 2.7L12.1 15.6M6.7 10.5L12 16L17.7 10M3.2 15.5L3.5 20.4Q12 21 20.7 20L20.9 15.2","M3 18H21L20 20L4 21Z");
export const Upload = pen("upload","M11.8 16L12 3.1M6.8 8.6L12 3L17.9 8.4M3.2 15.5L3.5 20.4Q12 21 20.7 20L21 15.2","M3 18H21L20 20L4 21Z");
export const RefreshCw = pen("refresh","M3.3 10.3C5-1 19.5.8 21.3 9.9L21.1 4M21.3 10L16 9.3M20.6 13.7C19.4 24 5.8 24 2.7 14.2L2.9 20.1M2.7 14L8.5 14.8");
export const RotateCcw = pen("return","M3 9.3C6.8.5 20.5.6 21.3 11.6C21.7 22 7.9 24.9 3.9 15M2.8 3L2.8 9.8L9 9.3");
export const ShieldCheck = pen("verified","M12 2.1Q16.5 5.1 20.4 5.5C21 13 19.7 18.6 12 22C5.6 19.8 2.8 13 3.8 5.7Q8 5.3 12 2.1ZM8 12.1L11.2 15L16.4 9.2","M12 2Q9 5 4 6Q3 18 12 22Z");

// Small still lifes. Row prints and the account/category ticket labels share
// the same silhouettes as the icon picker, without overriding any brand.
export const Coffee = pen("coffee",
  "M3.2 9.6Q3 18 8 18.9L12.7 18.8Q16.8 18 17 9.1Q10 10.4 3.2 9.6ZM17.4 10.2C23.2 8 22.8 15.7 16.4 15.4M2 20.6Q9.6 22.1 20.4 20.3M7 6.4Q4.6 4.8 7.3 2.6M12.3 6.9Q10.4 4.6 13.4 2.4",
  "M4 11Q9 18 16 13L13 19H7Z","M5.7 13L7.2 16.5M8 15L8.9 16.8");
export const Soup = pen("soup",
  "M2 10.3Q3 18.6 9 19L15 18.9Q20.5 17.3 22 10.1Q12 11.9 2 10.3ZM7 21L17 20.7M11 10Q10.6 6 14.1 5.2L22 2M14 10Q14 7.5 16 7L22 5.8M6.8 7.4Q5 5.4 7.5 3.6",
  "M3 12L6 17L12 19Q19 18 21 12Q13 17 3 12Z","M5.9 13.1L8 16M8.4 13.6L10.4 16.7M11 14L12 15.6");
export const Utensils = Soup;
export const Train = pen("train",
  "M5.1 5.9Q5 2.4 9.6 2.2H15Q19 2 19 6L19.4 14.7Q19.2 18.1 16.1 18.1L7.6 18.5Q4.6 18.3 4.8 14.6ZM5 6L19 5.6M5 12.1L19.2 11.8M11.8 6V11.6M8 14.9L8.4 14.8M15.9 14.8L16.4 14.8M8.3 18.7L5 22M16 18.3L19.1 21.9",
  "M5 12H19V17L5 18Z","M7.2 9.9L9.5 7.5M14.1 9.9L16.2 7.8M8.4 20.4L16.3 20.1");
export const TrainFront = Train;
export const ShoppingBag = pen("bag",
  "M4.7 7.7L19.2 7L21.3 20.5L3 21.3ZM8.3 10Q7.9 2.7 11.5 2.5C15.3 2.2 16 5.9 15.9 9.7",
  "M4 8L7 8L7 19L19 19L21 21H3Z","M6.4 10L5.5 17.8L8.6 20.7M15 17.4L17.7 14.2M17.4 17L18.2 16");
export const ShoppingBasket = ShoppingBag;
export const House = pen("house","M2 11.4Q7.1 7.2 12.1 2.4L22 10.5M5.2 9L5.3 20.8L19.6 20.5L19.2 8M10.3 20.4L10 13.2L14.5 13.1L14.3 20.2M16.3 5.3L16.2 3L18.5 3L18.6 7","M2 11L12 2L21 10L12 6ZM10 14H14V21H10Z","M7 14V17M17.1 15V17");
export const Home = House;
export const Stethoscope = pen("first-aid","M3.1 7L20.7 6.4L21.6 20.5L2.6 21ZM8 6.6Q7.8 2 10 2.4H14Q16 2 15.8 6.5M9 13.7L15.3 13.5M12 10.6L12.3 16.9","M3 7H6V20H3ZM18 7H21V20H18Z","M6.2 8.3L6.5 19M18.1 8L18.1 19");
export const HeartPulse = pen("health","M2.6 10.9C1 3.6 8.4 1 12 6.6C16.5-.2 24.5 5.7 20.7 12.8Q19 16.7 12 21.3L5.1 15.8M2.3 13.1L8 12.9L10.5 9L13.4 15L15.2 11.9H18","M6 16Q13 19 20 13L12 21Z");
export const Plane = pen("plane","M2.1 9.3L22 2.9L15.7 21.3L10 15.2L7.2 20L7.8 13.1ZM7.9 13L21.9 3L10 15.3","M8 13L22 3L10 16L7 20Z","M13 16.3L15 18.6M15 15.3L16 16.4");
export const Landmark = pen("bank","M2 8.4L11.9 2.3L22 7.8ZM5.3 10.8L5.2 17.2M9.8 10.5L10 16.9M14.1 10.5L14.3 17M18.6 10.2L18.8 16.9M4 18.9L20.1 18.6M2 21.6L22 21","M2 8L12 2L22 8ZM4 18L20 18L22 21H2Z","M11.6 5.8H12.6M7 11L7.1 15.5M16 11L16 15.5");
export const CreditCard = pen("credit","M2.2 6.7Q2.3 5.1 4.6 5L19.6 4.1Q21.6 4 21.6 6.3L22.1 17Q22 18.7 20 18.8L4.8 19.4Q2.6 19.7 2.6 17.6ZM2.5 10L21.6 9.2M6 15.2L10 15","M2 6L21 5L22 9L2 10Z","M15 15.6L17.8 12.6M17.3 15.5L19 13.5");
export const Coins = pen("coins","M2.6 7C2.4 2.2 15.5 2.4 15.7 6.5C15.6 11.1 2.6 11.3 2.6 7ZM2.6 7L3 16.8Q4.1 20 9.4 19.1M2.9 12Q4.6 14.7 9.5 14M15.6 6.4L15.7 9.7M16.3 10C9 10.3 9.7 22.1 17 21.1C24.5 20.6 23.7 9.3 16.3 10Z","M3 7L10 10L10 19L3 17ZM12 15Q19 20 22 14C22 23 12 24 12 15Z","M6 11L6.2 12.5M6 15L6.2 17M14.6 14L18.9 13.9M16.9 13.4V18.2");
export const PiggyBank = pen("savings","M4.6 10C5.2 4.6 13 4 15.8 6.3L19 4.1L19.1 9L22 10.6L21.6 15L18.3 16L17.4 20.2L14.4 20L14 17.5L9 18L8.4 20.6H5.2L5 16Q3.2 14 4.6 10ZM4.4 11C-.1 12 1 6 3 8M9 8L13 7.7M16.5 10.9L16.7 11","M4 12Q9 18 19 14L17 20L14 18H9L6 20Z");
export const ChartColumn = pen("bars","M2 21L22 20.5M4 18L3.9 11L7.1 10.8L7.3 18M10.4 18.1L10.2 4L14 3.9L13.8 17.8M17.2 17.9L17 7.4L20 7L20.3 17.8","M4 11H7V19H4ZM10 4H14V19H10ZM17 7H20V19H17Z","M11.7 9L12.8 8M11.7 12L12.8 11M11.7 15L12.8 14");
export const ChartPie = pen("pie","M10.4 3.2C-1.4 5-.4 21.9 12 21.5C17 21.5 20.8 17.1 21.3 13L10.9 13.5ZM13.6 2.1L13.7 10.3L22 9.9Q21.2 3.1 13.6 2.1Z","M14 2Q21 3 22 10L14 11Z","M5.1 15.7L7.5 18M5 13L8 16");
export const PieChart = ChartPie;
export const Cloud = pen("cloud","M7.2 18.7C.9 18.9-.3 10.1 5.8 9.7C6.7 1.8 17 2.8 17.7 9.1C23.6 8.6 24 18.5 17.4 18.3Z","M3.3 14Q13 20 21 13Q20.8 20 4.9 18Z","M6 14L8 16M9 14L10.3 15.1");
export const AppWindow = pen("app","M2.5 5L21.3 4.3L21.6 19L2.7 19.6ZM2.7 9.5L21.4 8.9M6 7.2H6.2M9.2 7H9.4M8.8 12.2L6.9 14.1L9.4 16M14.9 12L17.2 13.8L15.1 16","M3 5H21V9L3 10Z");
export const Laptop = pen("laptop","M4.8 4.7L19.3 4L19.6 15.4L4.5 15.7ZM4.4 15.7L1.4 19Q1.8 20.1 4 20.3L20.7 19.9Q23.4 19.8 22 18.7L19.5 15.4M10 17.9H14","M5 16H20L22 20L2 20Z","M7 10L10 7M9 11L11 9");
export const Ticket = pen("ticket","M3 5.5L20.4 4.6L21 9.4C17.2 10.1 17.6 14.5 21.4 14.3L21.6 18.4L3.2 19.5L2.8 14.8C6.4 13.5 5.8 10.3 2.6 10.4ZM14.1 6L14.2 7.7M14.4 11L14.6 12.5M14.7 15.5L14.8 18M7.3 9.2L11.1 9M7.7 12.6L10 12.5","M14 6L21 5L19 12L21 18L15 18Z");
export const Repeat = pen("repeat","M4 11.4L4 8.6Q4 5.5 7.5 5.4L20.4 5.1L17.3 2M20.6 5.1L17.1 8.8M20.3 12.7L20.4 15.9Q20 18.8 17 18.8L3.7 19.1L7 15.4M3.5 19.1L7.4 22");
export const Target = pen("target","M12 3C-.4 2.7-1.1 21.7 11.8 21.5C17.7 21.5 21.3 17.6 21.5 12M12 7.4C5.4 7 5.2 17.3 12.1 17C15.4 17 16.9 14.6 16.9 12M11.7 12L20.7 3.2M16.1 7.6L16.5 4.7L19.8 1.9L20.2 4L22 4.5L19.4 7.6Z","M11 8Q7 14 17 12Q17 18 10 17L7 12Z");
export const FileText = pen("paper","M4.5 2.8L14.4 2.2L19.8 7.2L20 21L4.3 21.7ZM14.2 2.6L14.1 7.6L19.7 7.3M8 11L16.2 10.7M8 14.4L16.3 14M8 17.6L12 17.4","M14 2L20 7L14 8Z");
export const Gift = pen("gift","M2.3 8.3L21.9 7.8L22 12.2L2.5 12.5ZM4 13L4.3 21L20.1 20.5L20.2 12M12.1 21L11.9 8Q3.3 7.9 6 3.5Q8.4 1 12 8Q14.7 1.5 18 3.4Q21 6.9 12 8","M3 8H21V12L3 13ZM10 13H14V21H10Z");
export const Car = pen("car","M2.9 11L6.4 5.3L17.9 4.9L21.2 10.5L21.7 17.6L2.7 18ZM3 11L20.4 10.6M5.3 14H7.8M16.5 14L19 13.9M5 18V20.5M19.2 17.9V20.1","M7 6L17 5L20 10L4 11Z","M7 9L9 6.8M10 9L11.7 7.3");
export const Music = pen("music","M9 17.4L8.7 5.1L20.2 2.6L20.7 15.1M9 8.6L20.3 6M8.8 17.3C7 13.4.6 16 2.9 19.6C4.4 21.7 9.4 20.9 8.8 17.3ZM20.6 15.2C19.7 11.3 12.3 13.8 14.6 17C16 19.1 21 17.8 20.6 15.2Z","M9 5L20 2V6L9 9ZM3 17H8V20H3ZM15 14H20V17H15Z");
export const Monitor = pen("monitor","M2.2 4.1L21.6 3.7L21.9 16L2.6 16.5ZM11.7 16.9L11.9 20.4M7.4 21L16.9 20.7","M3 13L21 12V16H3Z","M5.3 8.6L7.6 6M7 9L9.3 6.7");
export const Sun = pen("sun","M11 6.6C4.4 7.5 5.9 18.5 12.6 17.3C19.8 16.7 18 5.7 11 6.6ZM11.8 2L12 3.6M18.5 5.9L20 4.6M20 12H22M18.1 18L19.6 19.3M12 20V22M5.8 18.2L4.6 19.7M2 12H4M4.3 4.5L5.8 6","M7 11C10 16 16 14 17 10Q18 18 11 17Q6 17 7 11");
export const Moon = pen("moon","M14 2.4C2.5 1.2-1.6 18.9 10 21.1Q18.3 23.1 21.6 13.3C13.7 17.3 7.9 7.3 14 2.4Z","M13 2Q1 17 20 15Q18 23 8 20Q-1 14 7 5Z","M6 12L7 15M8 13L9.5 16");

// Household bills and errands. These also print inside the row vignettes.
export const Droplets = pen("water",
  "M9.5 3C7 6.7 2.7 11.5 3 15.3C3.3 23.2 15.6 23.1 16 15Q16 10.8 9.5 3ZM17.7 2.5Q12.5 10 17.7 10.7C23.2 10.7 20.3 5.4 17.7 2.5Z",
  "M5 14Q9 16 15 13C16 21 5 23 5 14","M6.1 15.3Q6.6 18.3 9.3 18.4");
export const Flame = pen("gas",
  "M5.4 9.1Q6 11.5 7.4 12C9.4 10.4 11 6.2 9.5 2.2C14 3.5 16.4 7.9 16.1 11L18.4 8.4C24.3 20.3 13.8 23.4 7.6 20.4Q1.9 17.5 5.4 9.1Z",
  "M9 21Q7 17 12 12Q18 20 14 21Z","M9.7 20.7Q7.9 17.7 12.3 13.6Q16.7 18 14.5 21");
export const Zap = pen("electricity","M13.3 2.5L4.2 13.6L11.2 13.2L9.9 21.7L20.3 9.6L12.7 10.1Z",
  "M4 13L13 3L11 11L18 10L10 21L12 12Z","M8.4 11L11.3 7M13.7 14.9L16.1 12");
export const Wifi = pen("wireless",
  "M2.1 9.2Q11.1.4 21.9 8.8M5.5 12.4Q11.8 6.6 18.6 12M8.4 15.8Q12 12.4 15.7 15.3M12 18.2A1 1 0 1 1 11.9 20.2A1 1 0 1 1 12 18.2Z",
  "M3 10Q12 1 21 9L12 20Z","M6.3 7Q9.8 4.8 13.3 5.4");
export const Fuel = pen("fuel",
  "M2 21L16 20.5M4 20.6L4.3 4.9Q4 3 6.4 3L12.7 2.7Q14.2 2.7 14.1 4.9L14 20.1M4.7 10.4L13.8 10M14.4 13.5C20.5 11.4 14.3 19.4 19.2 18.9Q21 18.9 20.6 15.8L20.3 8.8L17.5 5.7M19 7.6L17.9 10.2L20.1 12.4",
  "M5 11L13 10L14 20L5 20Z","M6.5 5.4L11.7 5.1M6.8 14.7L6.5 18");
export const CircleParking = pen("parking",ring+"M9.4 17L9.6 7.2C18 5.6 18.3 13.7 9.8 12.9",
  "M4 8Q9 3 17 4Q6 11 6 18Z","M7 18Q11 21 16 18.5");
export const Package = pen("parcel",
  "M2.7 7.4L11.7 2.8L21 6.7L21.4 16.7L12.3 21.5L3.1 17ZM3.4 7.6L12.1 11.9L20.7 7.1M12 12L12.3 21M7.3 5L16.4 9.5L16.6 13.2",
  "M12 12L21 7L21 17L12 21Z","M5 13.8L9 15.4M5.2 16L7.2 16.8");
export const Wrench = pen("repairs",
  "M8.8 14.7L11.7 11.7C8.8 6.2 14.1 1.5 18.4 2.9L14.9 6.3L17.5 9.1L21.3 5.6C23.1 10.1 18.4 15.2 13.4 13L6.7 20.3C3.7 23 1 19.9 3.7 17Z",
  "M3 18L13 12L16 13L6 21L3 20Z","M5.9 18.4L6.1 18.5M14.4 10.8Q18.1 12.1 19.7 9");
export const Shirt = pen("clothing",
  "M8.8 3.2Q12.5 8.7 15.4 3L21.8 6.3L19.7 11L17.2 10L17.6 20L6.3 20.5L6.9 10L4.2 11.3L2 6.8Z",
  "M6.8 12L17.3 9L17 19.9L6.7 20Z","M9 5.9Q12.6 10.9 15.8 5.5M8.8 18.1L15.2 17.8M13.1 11.7L15.3 11.5");
export const Scissors = pen("scissors",
  "M7.4 7.2C11.6 2.5 3.3.2 3.2 5.9C3.1 9.1 7.6 8.8 9.1 6.5M7 15.9C3 14.7 1.3 20.7 5.6 21.3C9.9 22 10.5 16.5 7 15.9ZM8.5 7.7L21.6 19.1M8.4 16.3L20.6 3.8",
  "M12 13L15 14L20 19Z","M12.4 11.7L12.6 11.8M14.3 11.4L19 6.1");
export const PawPrint = pen("paws",
  "M4.8 14C.3 14.3 1.2 7.9 3.7 8Q7.3 9.4 4.8 14ZM9.8 9C7.4 9.5 5 3.5 8.5 2.6C11.7 2.5 12.6 8.1 9.8 9ZM15 8.8C12.4 8.4 13 2.5 16.1 3C19.4 3.1 17.7 9 15 8.8ZM19 13.7C16.4 12.4 19.4 6.9 21.6 8.8C23.4 10.7 21.4 14.6 19 13.7ZM7.3 14.3C12.3 6.5 16.2 12.1 18.6 16.8C19.7 21 16 22 13.6 20.5Q12.1 19.6 9.7 20.8C3.8 22.2 4.3 16.9 7.3 14.3Z",
  "M6 17Q10 10 13 12C20 16 19 22 13 20L7 21Z","M8 17L9.4 14.9");
export const Dumbbell = pen("gym",
  "M3.2 14L10 20.7M5 11L13 19.2M11.5 5.1L19.5 13M14.1 3.2L21.3 9.9M9.8 13.3L13.9 9.2M11.9 15.1L16 10.9M4.5 18.4L3.1 19.8M19.9 4.1L18.4 5.5",
  "M4 15L6 12L12 19L9 21ZM12 6L15 4L21 10L19 12Z","M5.5 14.5L10.4 19M14.8 6L19.2 10.4");
export const Baby = pen("baby",
  "M11 4Q6 4.2 4 10C1 9.7.7 14.5 4.1 14.7C6 23.3 18.3 22.8 20.1 14.3C23.1 13.9 22.4 9.6 19.8 9.6Q18.3 4.2 12.6 3.9Q8.9 3.5 10.3 6.6C12.5 10 17 3.5 12 1.8M8.6 11.4L8.6 12.2M15.7 11.3L15.6 12M10.2 15.6Q12.2 17.8 14.6 15.6",
  "M4 14Q9 20 19 15Q12 25 4 14","M6.4 14.6L8 14.1M16 14L17.4 14.3");

// Common actions on a receipt, the archive and the account strip.
export const AlertTriangle = TriangleAlert;
export const AlertCircle = pen("caution",ring+"M12 7.1L12.2 13.2M12.2 16.5L12.1 16.6","M3 12Q7 20 21 11Q21 22 11 21Q3 21 3 12Z");
export const CircleAlert = AlertCircle;
export const Ban = pen("void",ring+"M5.6 5.5L18.7 18.3","M5 6L19 18Q8 24 4 15Z","M4 10L4.5 8M17 19L15 20");
export const Layers = pen("layers","M2.2 7.4L11.7 2.8L21.6 7L12.3 11.9ZM2.6 11.9L12.4 16.7L21.8 11.6M2.8 16.3L12.2 21L21.6 16.1",
  "M2 7L12 3L21 7L12 12Z","M6.2 7.7L11.4 5.1M9.3 8.4L13.3 6.3");
export const RotateCw = pen("redo","M20.5 9.2Q18.4 3.1 12.4 3.6C1.2 3.2.7 20.4 11.8 20.4Q18.4 20.7 20.3 14.5M20.3 3.4L20.7 9.4L14.7 9.3",
  "M15 9L20 4L20.7 9Z","M5.9 9.6L7 7.8");
export const History = pen("history","M3.4 9.1C6-2 24.5 2.5 20.5 15.3C18.7 22.4 7.5 23 3.8 15.5M3.2 4L3.2 9.8L8.2 9.5M12.3 7.7L12 12.5L15.1 14.6",
  "M12 5Q22 7 18 17L12 12Z","M5 16L7 18");
export const Copy = pen("copy","M8 10Q8 7.5 10.1 7.7L19.2 7.2Q21 7.2 20.8 9.6L20.6 18.9Q20.6 21 18.7 21L10.4 21.3Q8 21.4 8.1 19ZM15.6 5.1L15.7 3L3.4 3.6L3 16L5.5 16",
  "M9 11L19 9L20 20L9 21Z","M11.1 12.8L17.1 12.4M11.2 16L15.3 15.8");
export const Trash2 = pen("bin","M3.5 6.5L20.6 5.8M5.6 6.6L7.2 20.7L17.6 20.6L18.6 6.1M8.4 5.8Q8.4 2.5 11.7 2.5Q15.6 2.2 15.6 6M10 10.2L10.6 17M14.9 10L14.3 17.2",
  "M6 8L18 7L18 20L8 21Z");
export const ArrowRightLeft = pen("exchange","M3.1 7.7L20.4 7.2L16.3 3.3M20.6 16.2L3.7 16.9L7.7 20.3",undefined,"M16 9.6L19 8M5 15L7 13.6");
export const ArrowLeftRight = ArrowRightLeft;
export const ArrowRight = pen("right","M3.2 12.6L20.5 11.8M14.7 5.9L20.9 11.8L15.4 18.5");
export const ArrowLeft = pen("left","M20.5 11.4L3.3 12.2M9.5 5.8L3.2 12.3L9.8 18.1");
export const ArrowDownLeft = pen("pay-in","M19.1 5.2L5.1 19.3M5.2 9.3L4.9 19.3L14.7 18.8");
export const ArrowDownRight = pen("pay-out","M4.5 5.3L18.6 19M18.7 9L19 19.1L9.2 18.8");
export const Globe = pen("globe",ring+"M11 3.1Q3.7 12 11.4 21M13 3.1Q20.3 12 12.7 21M3.4 9.5Q11.1 10.5 20.7 9M3.2 14.4Q11 15.6 20.2 14.1",
  "M14 3Q23 6 20 16L15 19Q19 10 14 3Z");
export const Scale = pen("scale","M11.8 3L12.1 20.4M3.1 6.7L20.4 5.7M7 21L17.3 20.7M5.6 7L2 14.4L9 14.2L5.6 7M2 14.5Q5.7 20 9 14.2M18.3 6L14.9 13.5L22 13L18.3 6M15 13.7Q18.8 19.5 22 13.1",
  "M2 14L9 14L6 17ZM15 13L22 13L18 16Z");
export const Tag = pen("tag","M3 4.1L11.3 3.5L21.1 13L13.2 21.1L3 11ZM7.9 6.5a1.4 1.4 0 1 1-.1 2.8a1.4 1.4 0 1 1 .1-2.8",
  "M4 11L14 6L21 13L13 21Z","M11 15L14 17.7M14 14L15.8 15.5");
export const Tags = Tag;
export const BarChart3 = ChartColumn;
export const ChartNoAxesColumn = ChartColumn;
export const ShieldAlert = pen("shield-alert",
  "M4.1 6Q8.6 5.4 12 2.5Q15.8 5.1 20.2 5.6L19.6 12.4Q19.1 18.7 12 21.4Q4 18.4 4.1 11.9ZM12.1 7.5L12 12.8M12 15.6V15.8",
  "M5 12Q12 17 19 12Q17 20 12 21Q5 18 5 12Z");
export const Database = pen("storehouse","M4 6C3.7 1.7 19.7 1.5 20 5.6C20.1 9.5 4.3 10.4 4 6ZM4.2 6.1L4.6 18.1C4.6 22.2 20 21.9 20.2 17.6L20 5.7M4.4 12C4.7 16.4 20.2 15.4 20 11.5",
  "M6 13L7 20L13 21L12 15Z","M7.2 10.5L9.2 11M7.7 16.4L9.3 16.9");
export const FileUp = pen("send-page","M4.1 3.4L14 2.7L19.5 8L19.9 20.8L4.6 21.4ZM13.7 3L14.1 8.2L19.1 8M12.1 18L11.8 10M8.4 13.2L11.8 10L15.3 13.1",
  "M14 3L20 8L14 8Z","M6.4 6.5L6.8 11.5");
export const Lock = pen("padlock","M4.3 10Q4.3 9 6.1 9L17.7 8.6Q19.8 8.6 19.7 10.9L19.9 19.6Q19.8 21 18 21L5.9 21.2Q4.1 21 4.3 18.8ZM7.6 8.9Q6.9 2.4 11.8 2.3Q16.6 2.1 16.5 8.7M12.2 13.2L12 16.9",
  "M5 13L19 11L20 20L5 21Z","M6.6 15L7.2 19");
export const Terminal = pen("command","M2.7 5L21.1 4.1L21.3 19.6L3 20ZM6.3 9L9.9 12L6.6 15.4M12.9 15.3L17.3 15",
  "M3 5L21 4L21 8L3 10Z");
export const Paperclip = pen("clip","M8.1 13.8L14.4 7.6C16.5 5.7 18.1 7.7 16.4 9.6L8.8 17.6C4 22.1 1 15.4 4.8 12L13 3.9C18.4-1.3 25 5.9 19.7 11.3L10 21.4", undefined, "M4 16Q4.4 18.3 6 18");
export const CircleHelp = pen("help",ring+"M9.2 8.9C9.4 5.1 16.5 5.9 15 9.9Q14.6 11 12.8 12.1Q11.9 12.5 12.1 14.2M12 17L12.1 17.1",
  "M4 13Q11 21 20 13Q19 21 12 21Q4 20 4 13Z");
export const CircleQuestionMark = CircleHelp;
export const Ellipsis = pen("more","M4.8 12.1h.5M11.8 12h.5M19.2 11.9h.5", undefined,"M5.3 11.4v1.4M12.2 11.3v1.4M19.5 11.2v1.4");
export const Plug = pen("plug","M8.5 2.9L8.6 8.1M15.5 2.5L15.6 8M5.1 8.5L19.1 8M6.3 8.7Q5.8 16 11.2 16.5C17.2 17 18 13.7 17.9 8.3M12.3 16.6Q12.5 21.5 8 21.2",
  "M6 9L18 8Q18 16 12 16Q6 16 6 9Z","M8.5 10.8L9.1 13.4");

// Archival ledger, chart, hardware, and chrome instruments (Art-1 unified nib set).
export const ScrollText = pen("scroll",
  "M7.4 3.4Q13 2.7 18.4 3.2Q20.5 3.4 20.4 5.9Q20.3 8.2 18 8.3L17.6 17.6Q17.5 20.6 14.5 20.7L5.6 21Q3.2 21 3.3 18.3Q3.4 16 5.8 16.1L6.2 6.2Q6.3 3.6 7.4 3.4ZM18 8.3L15.1 8.4M5.8 16.1L14.2 15.8Q14.1 18.8 14.5 20.7M9.3 8.1L13.8 7.8M9.1 11.5L14.8 11.2",
  "M6.5 4.5L17.8 4L17 16L6 16.5Z","M8.2 5.4L7.8 14.1M6.4 18.4L12.1 18.2");
export const Maximize2 = pen("maximize",
  "M14.6 3.7Q17.7 3.3 20.4 3.4Q20.6 6.5 20.3 9.4M20.2 3.7Q17 7.1 14 9.9M9.4 20.4Q6.3 20.8 3.6 20.5Q3.4 17.6 3.8 14.6M3.9 20.3Q7.1 16.9 10.1 14",
  "M15 4H20V9ZM4 15V20H9Z","M16.2 5.6L18.4 5.5M5.6 18.4L7.8 18.3");
export const Cpu = pen("chip",
  "M6.4 6.5Q6.5 5.4 7.8 5.4L16.3 5.2Q17.9 5.1 18 6.8L18.2 16.4Q18.1 18.1 16.2 18.1L7.7 18.3Q6.2 18.3 6.3 16.7ZM9.4 9.6L14.7 9.4L14.9 14.6L9.5 14.8ZM9.1 2.4L9.2 5.2M14.7 2.2L14.6 5.1M9.2 18.4L9.1 21.5M14.8 18.3L14.9 21.4M2.4 9.2L6.1 9.1M2.3 14.8L6 14.7M18.2 9.1L21.7 9M18.3 14.7L21.8 14.5",
  "M9.4 9.6L14.8 9.4L14.9 14.7L9.5 14.8Z","M10.5 13.5L13.5 10.5M7.6 7.5L8.2 7.5");
export const List = pen("list",
  "M8.4 6.4Q14.2 5.9 20.7 6.1M8.3 12.2Q14.3 11.7 20.6 11.9M8.5 18Q14.2 17.6 20.5 17.8M3.7 6.3H4.3M3.7 12.1H4.3M3.8 17.9H4.4",
  "M8.4 5.4L20.5 5.2L20.4 7.4L8.4 7.5Z","M4 5.8V6.9M4 11.6V12.7M4.1 17.4V18.5");
export const Building2 = pen("building",
  "M6.5 21.1L6.9 4.3Q7 3.1 8.4 3.1L15.4 2.9Q16.9 2.9 17 4.4L17.4 20.8M2.8 21.2L21.3 20.7M6.7 11.6L3.6 11.9L3.8 21M17.2 9.8L20.4 10L20.5 20.7M10.2 21L10.3 16.6L13.9 16.5L13.8 20.9M9.7 7.1H10.5M13.5 7H14.3M9.7 10.7H10.5M13.5 10.6H14.3M9.7 14H10.5M13.5 13.9H14.3",
  "M7 4L17 3.5L17.2 20.8L13.8 20.9L13.9 16.5L10.3 16.6L10.2 21L6.8 21Z","M4.9 14.3V18.3M18.9 12.8V18");
export const ChartLine = pen("line-chart",
  "M3.3 3.4L3.6 19.8Q3.6 20.9 5.2 20.8L20.9 20.4M6.8 15.6Q9.4 12.6 11 11.1L14.5 14.2Q17.6 10.6 20.3 7.5",
  "M6.8 15.6L11 11.1L14.5 14.2L20.3 7.5L20.3 20.4L6.8 20.6Z","M11 11.1L11.1 19.6M14.5 14.2L14.6 19.6M18 10.3L18.1 19.6");
export const ChartNoAxesCombined = pen("combined-chart",
  "M3.3 11.4Q7.4 8.5 10.6 6.2L14 8.8Q17.6 5.9 20.6 3.5M17.2 3.5L20.8 3.3L20.5 6.8M4.6 20.6L4.8 15.2M9.5 20.5L9.6 12.4M14.5 20.4L14.6 14.2M19.5 20.3L19.6 10.5",
  "M4 15.5L20.2 10.8L20.2 20.4L4 20.7Z","M4.6 17.5L6.4 17.4M9.5 16.2L11.3 16.1M14.5 17.1L16.3 17M19.5 14.8L21 14.7");
export const PanelLeftClose = pen("panel-close",
  "M3.2 5.4Q3.3 3.6 5.4 3.6L18.7 3.3Q20.8 3.3 20.8 5.5L21 18.5Q21 20.6 18.8 20.6L5.5 20.9Q3.3 20.9 3.3 18.8ZM9.1 3.7L8.9 20.6M16.1 9.1Q14.2 10.7 12.7 12.1L16.2 15.2",
  "M3.4 4L9 3.8L8.9 20.6L3.5 20.7Z","M5.5 7.4L7.2 7.3M5.5 10.8L7.1 10.7M5.5 14.3L6.9 14.2");
export const PanelLeftOpen = pen("panel-open",
  "M3.2 5.4Q3.3 3.6 5.4 3.6L18.7 3.3Q20.8 3.3 20.8 5.5L21 18.5Q21 20.6 18.8 20.6L5.5 20.9Q3.3 20.9 3.3 18.8ZM9.1 3.7L8.9 20.6M13.2 9.1Q15.1 10.8 16.7 12.1L13.1 15.2",
  "M3.4 4L9 3.8L8.9 20.6L3.5 20.7Z","M5.5 7.4L7.2 7.3M5.5 10.8L7.1 10.7M5.5 14.3L6.9 14.2");

// Art-2 archival stamp, playback, shield, and bell nib icons.
export const FileCheck2 = pen("file-verified",
  "M4.6 3.1L14.2 2.5L19.6 7.4L19.8 19.6Q19.8 21.1 18 21.2L11.5 21.3M14 2.8L13.9 7.8L19.4 7.5M4.6 3.1L4.4 13.8M3 17.6Q5.1 19.4 6.4 20.9Q9.2 17.2 12.4 14.3",
  "M14 2.7L19.5 7.5L13.9 7.8ZM5 12L17 11.4L17.4 18.6L11 19.5Z","M8.1 11.1L15.6 10.8M4.1 17.4L6.3 19.4");
export const Pause = pen("pause",
  "M5.7 4.4Q5.8 3.5 7.1 3.5L9.4 3.4Q10.6 3.4 10.6 4.7L10.8 19.3Q10.8 20.5 9.4 20.5L7.1 20.7Q5.7 20.7 5.7 19.4ZM13.5 4.2Q13.6 3.3 14.9 3.3L17.2 3.2Q18.4 3.2 18.4 4.5L18.6 19.1Q18.6 20.3 17.2 20.3L14.9 20.5Q13.5 20.5 13.5 19.2Z",
  "M5.8 4H10.6V20.5H5.8ZM13.6 3.8H18.4V20.3H13.6Z","M7.4 7.2L7.5 17.2M15.2 7L15.3 17");
export const Play = pen("play",
  "M6.1 4.1Q6.2 2.8 7.8 3.6L19.3 10.8Q20.7 11.8 19.2 13L7.8 20.4Q6.1 21.3 6 19.7Z",
  "M6.4 4.2L19.2 11.9L6.4 19.8Z","M8.8 7.6L8.9 16.4M11.6 9.5L11.7 14.5");
export const Shield = pen("shield",
  "M12 2.2Q16.4 5.1 20.3 5.5C20.9 13 19.6 18.5 12 21.9C5.5 19.7 2.9 12.9 3.8 5.7Q8 5.2 12 2.2Z",
  "M12 2.4Q8.6 5.1 4 5.8Q3.6 17.8 12 21.7Z","M12 5.4L12.1 18.4M7.8 11.5L11.6 11.3");
export const BellRing = pen("bell-ring",
  "M6.3 14.8Q6.5 7.4 12 6.8Q17.5 7.2 17.8 14.6L19.7 17.6L4.3 18.1ZM12 4.3V6.6M9.7 18.2Q10.5 21.3 12.2 21.2Q14 21.1 14.5 18M3.4 9.2Q2.1 6.4 4.4 4.1M20.6 8.9Q21.9 6.1 19.5 3.9",
  "M6.4 14.6Q6.8 7.6 12 7Q17.2 7.5 17.6 14.6L19.2 17.5L4.8 17.9Z","M9.1 10.3Q8.4 12.6 8.5 15.1M11.4 15.6L15.6 15.4");
