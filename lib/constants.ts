import {
  Bike,
  BookOpen,
  BriefcaseBusiness,
  Building2,
  CircleDollarSign,
  Gavel,
  GraduationCap,
  HandCoins,
  HeartPulse,
  Home,
  MapPinned,
  School,
  ShieldCheck,
  Trees,
  UserRoundCog,
  UsersRound
} from "lucide-react";

export const DECISION_CARD_PAGE_SIZE = 12;

/**
 * Upper bounds for caller-supplied pagination.
 *
 * The aggregate ("all jurisdictions") decision view cannot use a database
 * offset, because it merges rows from every jurisdiction before it knows what
 * lands on a given page. It instead fetches `page * pageSize` candidates from
 * each jurisdiction and slices in memory, so an unbounded page number turns one
 * request into a multi-million-row scan against every configured project.
 *
 * These caps sit far above any realistic catalogue size (500 pages of 12 is
 * 6,000 cards per jurisdiction) while keeping the worst case finite. They also
 * bound the `unstable_cache` key space, which is keyed on page and page size.
 */
export const MAX_DECISION_CARD_PAGE = 500;
export const MAX_DECISION_CARD_PAGE_SIZE = 48;

export const CATEGORIES = [
  "Housing",
  "Transportation",
  "Public Safety",
  "Parks & Environment",
  "Budget & Taxes",
  "Business & Development",
  "Schools & Youth",
  "City Services"
] as const;

export const SCHOOL_CATEGORIES = [
  "Teaching & Learning",
  "Students & Families",
  "School Buildings & Grounds",
  "School Funding",
  "Teachers & Staff",
  "Safety & Wellness",
  "Enrollment & Boundaries",
  "Board & Administration"
] as const;

export const ALL_CATEGORIES = [...CATEGORIES, ...SCHOOL_CATEGORIES] as const;

export type CategoryName = (typeof ALL_CATEGORIES)[number];
export type SchoolCategoryName = (typeof SCHOOL_CATEGORIES)[number];

export const CATEGORY_DEFINITIONS: Record<
  CategoryName,
  {
    slug: string;
    description: string;
    tone: string;
    icon: typeof Home;
  }
> = {
  Housing: {
    slug: "housing",
    description: "Rent, affordable homes, zoning, and decisions that shape where people can live.",
    tone: "bg-surface text-[#734136] dark:text-[#d8b4ac] border-black/15",
    icon: Home
  },
  Transportation: {
    slug: "transportation",
    description: "Roads, bike lanes, parking, transit, traffic safety, and how people move around town.",
    tone: "bg-surface text-[#2b5d97] dark:text-[#a0bfe4] border-black/15",
    icon: Bike
  },
  "Public Safety": {
    slug: "public-safety",
    description: "Police, fire, emergency response, disaster planning, and neighborhood safety.",
    tone: "bg-surface text-[#765c24] dark:text-[#e2cea1] border-black/15",
    icon: ShieldCheck
  },
  "Parks & Environment": {
    slug: "parks-environment",
    description: "Parks, waterfronts, climate work, trees, open space, and environmental protections.",
    tone: "bg-surface text-[#42652a] dark:text-[#bddba9] border-black/15",
    icon: Trees
  },
  "Budget & Taxes": {
    slug: "budget-taxes",
    description: "Public spending, fees, taxes, bonds, contracts, and the tradeoffs behind public money.",
    tone: "bg-surface text-[#725722] dark:text-[#e3cda1] border-black/15",
    icon: CircleDollarSign
  },
  "Business & Development": {
    slug: "business-development",
    description: "New buildings, local businesses, economic development, permits, and major projects.",
    tone: "bg-surface text-[#2a665d] dark:text-[#a8dbd4] border-black/15",
    icon: BriefcaseBusiness
  },
  "Schools & Youth": {
    slug: "schools-youth",
    description: "Youth programs, school partnerships, students, childcare, and family-facing services.",
    tone: "bg-surface text-[#5c4a78] dark:text-[#bfb3d0] border-black/15",
    icon: GraduationCap
  },
  "City Services": {
    slug: "city-services",
    description: "Utilities, public works, permits, libraries, maintenance, and everyday local government operations.",
    tone: "bg-surface text-[#365d6a] dark:text-[#aeccd6] border-black/15",
    icon: Building2
  },
  "Teaching & Learning": {
    slug: "teaching-learning",
    description: "Curriculum, instruction, academic programs, assessments, and classroom learning.",
    tone: "bg-surface text-[#4d4f91] dark:text-[#afb0d5] border-black/15",
    icon: BookOpen
  },
  "Students & Families": {
    slug: "students-families",
    description: "Student services, family support, meals, childcare, and school-community programs.",
    tone: "bg-surface text-[#7a4770] dark:text-[#d2b2cc] border-black/15",
    icon: UsersRound
  },
  "School Buildings & Grounds": {
    slug: "school-buildings-grounds",
    description: "Classrooms, campuses, playgrounds, construction, repairs, and school grounds.",
    tone: "bg-surface text-[#42652a] dark:text-[#bddba9] border-black/15",
    icon: School
  },
  "School Funding": {
    slug: "school-funding",
    description: "District budgets, parcel taxes, bonds, grants, spending, and financial planning.",
    tone: "bg-surface text-[#725722] dark:text-[#e3cda1] border-black/15",
    icon: HandCoins
  },
  "Teachers & Staff": {
    slug: "teachers-staff",
    description: "Hiring, compensation, labor agreements, professional development, and district employees.",
    tone: "bg-surface text-[#2a665d] dark:text-[#a8dbd4] border-black/15",
    icon: UserRoundCog
  },
  "Safety & Wellness": {
    slug: "safety-wellness",
    description: "Campus safety, emergency planning, physical health, mental health, and student wellness.",
    tone: "bg-surface text-[#765c24] dark:text-[#e2cea1] border-black/15",
    icon: HeartPulse
  },
  "Enrollment & Boundaries": {
    slug: "enrollment-boundaries",
    description: "Enrollment, attendance areas, school assignments, transfers, and boundary changes.",
    tone: "bg-surface text-[#2b5d97] dark:text-[#a0bfe4] border-black/15",
    icon: MapPinned
  },
  "Board & Administration": {
    slug: "board-administration",
    description: "Board governance, superintendent matters, district policies, and central administration.",
    tone: "bg-surface text-[#365d6a] dark:text-[#aeccd6] border-black/15",
    icon: Gavel
  }
};

export const STATUS_TONES: Record<string, string> = {
  "Upcoming vote": "border-civic/25 bg-civic-tint text-[#164a91] dark:text-[#95bbef]",
  "Routine approval": "border-[#c6cbd8] dark:border-[#3f4759] bg-[#f4f5f8] dark:bg-[#242a36] text-[#4b5367] dark:text-[#b8becb]",
  "Under discussion": "border-[#e7ba6a] dark:border-[#6a552e] bg-[#fff7e8] dark:bg-[#332f27] text-[#7a4808] dark:text-[#f0c794]",
  Passed: "border-[#9fc6b2] dark:border-[#3c574f] bg-[#effbf3] dark:bg-[#1e352f] text-[#24613c] dark:text-[#a6debc]",
  Tabled: "border-[#f0c75e] dark:border-[#6a5a2e] bg-[#fff9e9] dark:bg-[#333127] text-[#73561a] dark:text-[#e8cf9b]",
  Cancelled: "border-[#e5b6b3] dark:border-[#603638] bg-[#fff1f0] dark:bg-[#332227] text-[#9f2a20] dark:text-[#eaa099]",
  "Information only": "border-[#bed0dc] dark:border-[#3a4e5e] bg-tile text-tile-ink",
  Upcoming: "border-civic/25 bg-civic-tint text-[#164a91] dark:text-[#95bbef]",
  Past: "border-black/15 bg-[#f4f5f6] dark:bg-[#1d232b] text-black/65"
};
