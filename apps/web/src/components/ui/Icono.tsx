import type { ComponentType, SVGProps } from 'react';
import {
  ScissorsIcon, SunIcon, ComputerDesktopIcon, AcademicCapIcon, MusicalNoteIcon, CheckBadgeIcon, TrophyIcon, ScaleIcon, BookmarkIcon, EyeIcon, RocketLaunchIcon, ArrowTrendingDownIcon, SparklesIcon,
  UserGroupIcon, UserIcon, ClipboardDocumentListIcon, ArrowUpTrayIcon, ArrowDownTrayIcon, ArrowRightOnRectangleIcon, TicketIcon,
  AdjustmentsHorizontalIcon, GiftIcon, PencilSquareIcon, TrashIcon, CameraIcon, PhotoIcon, PaperAirplaneIcon, BuildingOffice2Icon, LightBulbIcon,
  ArrowPathIcon, ArrowTrendingUpIcon, BanknotesIcon, BeakerIcon, BellAlertIcon,
  BoltIcon, BriefcaseIcon, BuildingLibraryIcon, CakeIcon, CalendarDaysIcon, ChartBarIcon, ChartPieIcon,
  ChatBubbleLeftRightIcon, CheckIcon, ClockIcon, CreditCardIcon, DevicePhoneMobileIcon, DocumentDuplicateIcon,
  DocumentTextIcon, ExclamationTriangleIcon, FilmIcon, FlagIcon, FolderIcon, GlobeAltIcon, HeartIcon, HomeIcon,
  LifebuoyIcon, LockClosedIcon, MagnifyingGlassIcon, MapPinIcon, MapIcon, NoSymbolIcon, PhoneIcon,
  QuestionMarkCircleIcon, ReceiptPercentIcon, ShieldCheckIcon, ShoppingBagIcon, ShoppingCartIcon,
  Squares2X2Icon, TruckIcon, WrenchScrewdriverIcon,
} from '@heroicons/react/24/outline';

type Dibujo = ComponentType<SVGProps<SVGSVGElement>>;

const DIBUJOS: Readonly<Record<string, Dibujo>> = {
  '🏦': BuildingLibraryIcon, '📊': ChartBarIcon, '🔁': ArrowPathIcon, '📅': CalendarDaysIcon, '🗓': CalendarDaysIcon,
  '🥧': ChartPieIcon, '🤔': QuestionMarkCircleIcon, '🛟': LifebuoyIcon, '🎯': FlagIcon, '💳': CreditCardIcon,
  '📈': ArrowTrendingUpIcon, '🧭': AdjustmentsHorizontalIcon, '🧾': DocumentTextIcon, '📄': DocumentTextIcon,
  '🐷': BanknotesIcon, '💵': BanknotesIcon, '💰': BanknotesIcon, '💸': BanknotesIcon, '🌱': ArrowTrendingUpIcon,
  '🛒': ShoppingCartIcon, '🛍': ShoppingBagIcon, '🍔': CakeIcon, '💊': BeakerIcon, '⛽': TruckIcon,
  '🔧': WrenchScrewdriverIcon, '🏠': HomeIcon, '💡': LightBulbIcon, '⚡': BoltIcon, '🌐': GlobeAltIcon, '📞': PhoneIcon, '🎬': FilmIcon,
  '📱': DevicePhoneMobileIcon, '🛡': ShieldCheckIcon, '💼': BriefcaseIcon, '⏰': BellAlertIcon, '🚨': BellAlertIcon,
  '⚠': ExclamationTriangleIcon, '⏳': ClockIcon, '👯': DocumentDuplicateIcon, '💬': ChatBubbleLeftRightIcon,
  '🔒': LockClosedIcon, '🔎': MagnifyingGlassIcon, '🔍': MagnifyingGlassIcon, '🧩': Squares2X2Icon, '🗂': FolderIcon, '📁': FolderIcon, '📭': FolderIcon, '✂': ScissorsIcon, '🏖': SunIcon, '💻': ComputerDesktopIcon, '🎓': AcademicCapIcon,
  '💍': HeartIcon, '🎸': MusicalNoteIcon, '🏥': BuildingOffice2Icon,
  '🎁': GiftIcon, '✏': PencilSquareIcon, '🗑': TrashIcon, '📷': CameraIcon, '📸': CameraIcon, '🖼': PhotoIcon,
  '✈': PaperAirplaneIcon, '🏢': BuildingOffice2Icon, '🏪': BuildingOffice2Icon, '📦': ShoppingBagIcon,
  '🎉': CheckBadgeIcon, '🏆': TrophyIcon, '🥇': TrophyIcon, '👑': TrophyIcon, '⚖': ScaleIcon, '🏗': WrenchScrewdriverIcon,
  '🛑': NoSymbolIcon, '🐌': ClockIcon, '🕐': ClockIcon, '💧': BanknotesIcon, '📌': BookmarkIcon, '👀': EyeIcon, '🚀': RocketLaunchIcon,
  '📉': ArrowTrendingDownIcon, '🚗': TruckIcon, '🥑': ShoppingCartIcon, '✨': SparklesIcon, '🤝': UserGroupIcon, '🏡': HomeIcon,
  '🔄': ArrowPathIcon, '📆': CalendarDaysIcon, '📋': ClipboardDocumentListIcon, '📤': ArrowUpTrayIcon, '🤖': SparklesIcon,
  '📵': NoSymbolIcon, '🚪': ArrowRightOnRectangleIcon, '🎟': TicketIcon, '🔐': LockClosedIcon, '👤': UserIcon, '👥': UserGroupIcon,
  '🪙': BanknotesIcon, '💾': ArrowDownTrayIcon, '✅': CheckIcon, '✔': CheckIcon, '🚫': NoSymbolIcon, '📍': MapPinIcon, '🗺': MapIcon, '🏷': ReceiptPercentIcon, '💙': HeartIcon,
};

/**
 * Un icono de línea en el sitio de un emoji.
 *
 * Los datos (categorías, avisos, objetivos) guardan un emoji, y cada teléfono
 * lo dibuja distinto y a todo color: es lo que más le quitaba seriedad a la
 * app. Aquí se traduce al pintar, sin tocar los datos. Uno que no esté en la
 * lista sale en gris, para que no rompa el tono.
 */
export default function Icono({ e, className = 'h-5 w-5' }: { readonly e?: string | null; readonly className?: string }) {
  if (!e) return null;
  const Dibujo = DIBUJOS[e.replaceAll('\uFE0F', '')];
  if (Dibujo) return <Dibujo aria-hidden="true" data-icono={e} strokeWidth={1.4} className={`icono inline-block shrink-0 ${className}`} />;
  return <span aria-hidden="true" data-icono={e} className="shrink-0 grayscale">{e}</span>;
}
