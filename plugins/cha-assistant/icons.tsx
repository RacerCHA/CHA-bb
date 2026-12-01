import {
  CalendarDays,
  CircleCheck,
  ArrowUpRight,
  Bell,
  BookOpen,
  Compass,
  Inbox,
  ListTodo,
  Moon,
  Send,
  SlidersHorizontal,
  Sparkles,
  Sun,
  Wallet,
} from "lucide-react";
const glyphs = {
  CalendarDays,
  ArrowUpRight,
  Bell,
  BookOpen,
  Compass,
  Inbox,
  ListTodo,
  Moon,
  Send,
  SlidersHorizontal,
  Sparkles,
  Sun,
  Wallet,
};
export function Glyph({ name }: { name: string }) {
  const Component = glyphs[name as keyof typeof glyphs] || CircleCheck;
  return <Component aria-hidden="true" size={17} strokeWidth={1.6} />;
}
