import { createClient, type SupabaseClient } from "@supabase/supabase-js";

export const ALL_JURISDICTIONS_SLUG = "all" as const;
export const JURISDICTION_PREFERENCE_COOKIE = "simplecity.jurisdiction";

export type JurisdictionSlug =
  | "foster-city"
  | "san-mateo-city"
  | "san-mateo-county"
  | "santa-clara-county"
  | "mountain-view"
  | "los-altos"
  | "los-altos-hills"
  | "los-altos-school-district"
  | "mvla-school-district"
  | "santa-barbara-county"
  | "santa-maria"
  | "santa-barbara-city"
  | "lompoc"
  | "goleta"
  | "carpinteria"
  | "guadalupe"
  | "solvang"
  | "san-francisco"
  | "menlo-park"
  | "east-palo-alto"
  | "redwood-city";
export type PublicJurisdictionSlug =
  | "foster-city"
  | "san-mateo"
  | "san-mateo-county"
  | "santa-clara-county"
  | "mountain-view"
  | "los-altos"
  | "los-altos-hills"
  | "los-altos-school-district"
  | "mvla-school-district"
  | "santa-barbara-county"
  | "santa-maria"
  | "santa-barbara-city"
  | "lompoc"
  | "goleta"
  | "carpinteria"
  | "guadalupe"
  | "solvang"
  | "san-francisco"
  | "menlo-park"
  | "east-palo-alto"
  | "redwood-city";
export type JurisdictionSelection = JurisdictionSlug | typeof ALL_JURISDICTIONS_SLUG;
export type PublicJurisdictionSelection =
  | PublicJurisdictionSlug
  | typeof ALL_JURISDICTIONS_SLUG;
export type CivicPlatform =
  | "primegov"
  | "escribe"
  | "iqm2"
  | "legistar"
  | "official-site"
  | "civicclerk"
  | "agenda-online"
  | "simbli"
  | "ic-board";
export type RegionSlug =
  | "san-francisco"
  | "north-san-mateo"
  | "south-san-mateo"
  | "santa-clara"
  | "santa-barbara";

export type JurisdictionConfig = {
  name: string;
  officialName: string;
  slug: JurisdictionSlug;
  regionSlug: RegionSlug;
  platform: CivicPlatform;
  timezone: string;
  sourceUrl: string;
  primegovUrl?: string;
  escribeUrl?: string;
  escribeStartDate?: string;
  /**
   * The address the agendas give for public comments. eSCRIBE pages hide email
   * addresses from automated readers, so it is set here, copied from an official
   * document that prints it.
   */
  publicCommentEmail?: string;
  /** For cities where each body has its own address, by the body's name. */
  publicCommentEmailByBody?: Record<string, string>;
  iqm2Url?: string;
  legistarUrl?: string;
  legistarClient?: string;
  officialSiteUrl?: string;
  meetingsUrl?: string;
  /**
   * OCR scanned agenda-item attachments as well as minutes. Changes the summary
   * source of every meeting with a scanned attachment, so enable it per source.
   */
  ocrAgendaAttachments?: boolean;
  civicClerkUrl?: string;
  simbliUrl?: string;
  supabaseUrl?: string;
  supabaseAnonKey?: string;
  supabaseServiceRoleKey?: string;
};

export type JurisdictionPublicOption = {
  name: string;
  slug: PublicJurisdictionSelection;
  parentCountySlug?: PublicJurisdictionSlug;
  kind?: "school-district";
};

const DEFAULT_FOSTER_CITY_PRIMEGOV_URL = "https://fostercity.primegov.com/public/portal";
export const DEFAULT_FOSTER_CITY_ESCRIBE_URL =
  "https://pub-fostercity.escribemeetings.com/";
const DEFAULT_SAN_MATEO_CITY_PRIMEGOV_URL = "https://sanmateo.primegov.com/public/portal";
const DEFAULT_SAN_MATEO_COUNTY_LEGISTAR_URL =
  process.env.SAN_MATEO_COUNTY_LEGISTAR_URL ||
  "https://sanmateocounty.legistar.com/Calendar.aspx";
const DEFAULT_SANTA_CLARA_COUNTY_IQM2_URL =
  "https://sccgov.iqm2.com/Citizens/Default.aspx?frame=no";
const DEFAULT_MOUNTAIN_VIEW_LEGISTAR_URL =
  process.env.MOUNTAIN_VIEW_LEGISTAR_URL ||
  "https://mountainview.legistar.com/Calendar.aspx";
const DEFAULT_SAN_FRANCISCO_LEGISTAR_URL =
  process.env.SAN_FRANCISCO_LEGISTAR_URL ||
  "https://sfgov.legistar.com/Calendar.aspx";
export const DEFAULT_SANTA_BARBARA_COUNTY_LEGISTAR_URL =
  process.env.SANTA_BARBARA_COUNTY_LEGISTAR_URL ||
  "https://santabarbara.legistar.com/Calendar.aspx";
const DEFAULT_GOLETA_LEGISTAR_URL = "https://goleta.legistar.com/Calendar.aspx";
const DEFAULT_SANTA_MARIA_ESCRIBE_URL = "https://pub-santamaria.escribemeetings.com/";
const DEFAULT_SANTA_BARBARA_CITY_ONBASE_URL = "https://records.santabarbaraca.gov/OnBaseAgendaOnline/";
const DEFAULT_LOMPOC_MEETINGS_URL = "https://www.cityoflompoc.com/government/committees-boards/city-council";
const DEFAULT_CARPINTERIA_CIVICCLERK_URL = "https://carpinteriaca.portal.civicclerk.com/";
// The City lists 2025 and earlier meetings in its CivicPlus Agenda Center; 2026 onward is on PrimeGov.
const DEFAULT_SOLVANG_PRIMEGOV_URL = "https://cityofsolvang.primegov.com/public/portal";
const DEFAULT_GUADALUPE_AGENDAS_URL = "https://cityofguadalupe.org/council-agendas/";
const DEFAULT_MENLO_PARK_AGENDAS_URL =
  process.env.MENLO_PARK_AGENDAS_URL ||
  "https://www.menlopark.gov/Agendas-and-minutes";
export const DEFAULT_EAST_PALO_ALTO_AGENDA_URL =
  "https://cityofepa.granicus.com/ViewPublisher.php?view_id=1";
export const DEFAULT_EAST_PALO_ALTO_MEETINGS_URL =
  "https://www.cityofepa.org/meetings";
const DEFAULT_REDWOOD_CITY_AGENDA_ONLINE_URL =
  process.env.REDWOOD_CITY_AGENDA_ONLINE_URL ||
  "https://meetings.redwoodcity.org/AgendaOnline/";
export const DEFAULT_LOS_ALTOS_CIVICCLERK_URL =
  "https://losaltosca.portal.civicclerk.com/";
export const DEFAULT_LOS_ALTOS_HILLS_CIVICCLERK_URL =
  "https://losaltoshillsca.portal.civicclerk.com/";
export const DEFAULT_LOS_ALTOS_SCHOOL_DISTRICT_SIMBLI_URL =
  "https://simbli.eboardsolutions.com/SB_Meetings/SB_MeetingListing.aspx?S=36030305";
export const SANTA_CLARA_REGION_MISSING_SUPABASE_CONFIG_MESSAGE = [
  "Santa Clara region Supabase configuration is missing. Set",
  "NEXT_PUBLIC_SANTA_CLARA_REGION_SUPABASE_URL,",
  "NEXT_PUBLIC_SANTA_CLARA_REGION_SUPABASE_ANON_KEY, and",
  "SANTA_CLARA_REGION_SUPABASE_SERVICE_ROLE_KEY."
].join("\n");
export const SAN_FRANCISCO_MISSING_SUPABASE_CONFIG_MESSAGE = [
  "San Francisco Supabase configuration is missing. Set",
  "NEXT_PUBLIC_SAN_FRANCISCO_SUPABASE_URL,",
  "NEXT_PUBLIC_SAN_FRANCISCO_SUPABASE_ANON_KEY, and",
  "SAN_FRANCISCO_SUPABASE_SERVICE_ROLE_KEY."
].join("\n");
export const MENLO_PARK_MISSING_SUPABASE_CONFIG_MESSAGE = [
  "Menlo Park Supabase configuration is missing. Set",
  "NEXT_PUBLIC_MENLO_PARK_SUPABASE_URL,",
  "NEXT_PUBLIC_MENLO_PARK_SUPABASE_ANON_KEY, and",
  "MENLO_PARK_SUPABASE_SERVICE_ROLE_KEY."
].join("\n");
export const SOUTH_SAN_MATEO_REGION_MISSING_SUPABASE_CONFIG_MESSAGE = [
  "South San Mateo region Supabase configuration is missing. Set",
  "NEXT_PUBLIC_SOUTH_SAN_MATEO_SUPABASE_URL,",
  "NEXT_PUBLIC_SOUTH_SAN_MATEO_SUPABASE_ANON_KEY, and",
  "SOUTH_SAN_MATEO_SUPABASE_SERVICE_ROLE_KEY."
].join("\n");
export const SANTA_BARBARA_REGION_MISSING_SUPABASE_CONFIG_MESSAGE = [
  "Santa Barbara region Supabase configuration is missing. Set",
  "NEXT_PUBLIC_SANTA_BARBARA_REGION_SUPABASE_URL,",
  "NEXT_PUBLIC_SANTA_BARBARA_REGION_SUPABASE_ANON_KEY, and",
  "SANTA_BARBARA_REGION_SUPABASE_SERVICE_ROLE_KEY."
].join("\n");

const publicClients = new Map<JurisdictionSlug, SupabaseClient>();
const serviceClients = new Map<JurisdictionSlug, SupabaseClient>();

export const KNOWN_JURISDICTION_SLUGS: JurisdictionSlug[] = [
  "foster-city",
  "san-mateo-city",
  "san-mateo-county",
  "mountain-view",
  "santa-clara-county",
  "los-altos",
  "los-altos-hills",
  "los-altos-school-district",
  "mvla-school-district",
  "san-francisco",
  "menlo-park",
  "east-palo-alto",
  "redwood-city",
  "santa-barbara-county",
  "santa-maria",
  "santa-barbara-city",
  "lompoc",
  "goleta",
  "carpinteria",
  "guadalupe",
  "solvang"
];

export const PUBLIC_JURISDICTION_OPTIONS: JurisdictionPublicOption[] = [
  { name: "All", slug: ALL_JURISDICTIONS_SLUG },
  { name: "San Francisco", slug: "san-francisco" },
  { name: "San Mateo County", slug: "san-mateo-county" },
  { name: "East Palo Alto", slug: "east-palo-alto", parentCountySlug: "san-mateo-county" },
  { name: "Foster City", slug: "foster-city", parentCountySlug: "san-mateo-county" },
  { name: "Menlo Park", slug: "menlo-park", parentCountySlug: "san-mateo-county" },
  { name: "Redwood City", slug: "redwood-city", parentCountySlug: "san-mateo-county" },
  { name: "San Mateo", slug: "san-mateo", parentCountySlug: "san-mateo-county" },
  { name: "Santa Clara County", slug: "santa-clara-county" },
  { name: "Los Altos", slug: "los-altos", parentCountySlug: "santa-clara-county" },
  { name: "Los Altos Hills", slug: "los-altos-hills", parentCountySlug: "santa-clara-county" },
  { name: "Mountain View", slug: "mountain-view", parentCountySlug: "santa-clara-county" },
  { name: "Santa Barbara County", slug: "santa-barbara-county" },
  { name: "Santa Maria", slug: "santa-maria", parentCountySlug: "santa-barbara-county" },
  { name: "Santa Barbara", slug: "santa-barbara-city", parentCountySlug: "santa-barbara-county" },
  { name: "Lompoc", slug: "lompoc", parentCountySlug: "santa-barbara-county" },
  { name: "Goleta", slug: "goleta", parentCountySlug: "santa-barbara-county" },
  { name: "Carpinteria", slug: "carpinteria", parentCountySlug: "santa-barbara-county" },
  { name: "Guadalupe", slug: "guadalupe", parentCountySlug: "santa-barbara-county" },
  { name: "Solvang", slug: "solvang", parentCountySlug: "santa-barbara-county" },
  {
    name: "Los Altos School District",
    slug: "los-altos-school-district",
    parentCountySlug: "santa-clara-county",
    kind: "school-district"
  },
  {
    name: "MVLA High School District",
    slug: "mvla-school-district",
    parentCountySlug: "santa-clara-county",
    kind: "school-district"
  }
];

export function toInternalJurisdictionSlug(
  slug: string | null | undefined
): string | null | undefined {
  if (slug === "san-mateo") return "san-mateo-city";
  return slug;
}

export function toPublicJurisdictionSlug(
  slug: JurisdictionSelection
): PublicJurisdictionSelection {
  if (slug === "san-mateo-city") return "san-mateo";
  return slug;
}

/**
 * Spanish labels for the jurisdictions whose names carry a translatable common
 * noun. City names are proper nouns and stay as they are in both locales.
 */
const SPANISH_JURISDICTION_LABELS: Record<string, string> = {
  [ALL_JURISDICTIONS_SLUG]: "Todos",
  "san-mateo-county": "Condado de San Mateo",
  "santa-clara-county": "Condado de Santa Clara",
  "santa-barbara-county": "Condado de Santa Bárbara",
  "los-altos-school-district": "Distrito Escolar de Los Altos",
  "mvla-school-district": "Distrito de Escuelas Secundarias MVLA"
};

export function getJurisdictionDisplayLabel(
  slug: string | null | undefined,
  locale: "en" | "es" = "en"
) {
  if (slug === ALL_JURISDICTIONS_SLUG || slug === "all") {
    return locale === "es" ? SPANISH_JURISDICTION_LABELS[ALL_JURISDICTIONS_SLUG] : "All";
  }
  if (locale === "es") {
    const spanish = SPANISH_JURISDICTION_LABELS[toInternalJurisdictionSlug(slug) || ""];
    if (spanish) return spanish;
  }
  const internalSlug = toInternalJurisdictionSlug(slug);
  if (internalSlug === "san-mateo-city") return "San Mateo";
  if (internalSlug === "san-mateo-county") return "San Mateo County";
  if (internalSlug === "santa-clara-county") return "Santa Clara County";
  if (internalSlug === "mountain-view") return "Mountain View";
  if (internalSlug === "los-altos") return "Los Altos";
  if (internalSlug === "los-altos-hills") return "Los Altos Hills";
  if (internalSlug === "los-altos-school-district") return "Los Altos School District";
  if (internalSlug === "mvla-school-district") return "MVLA High School District";
  if (internalSlug === "santa-barbara-county") return "Santa Barbara County";
  if (internalSlug === "san-francisco") return "San Francisco";
  if (internalSlug === "menlo-park") return "Menlo Park";
  if (internalSlug === "east-palo-alto") return "East Palo Alto";
  if (internalSlug === "redwood-city") return "Redwood City";
  return getJurisdictionBySlug(internalSlug)?.name || "Foster City";
}

function regionalCredentials(
  url: string | undefined,
  anonKey: string | undefined,
  serviceRoleKey: string | undefined
) {
  return url && anonKey && serviceRoleKey ? { url, anonKey, serviceRoleKey } : null;
}

export function getJurisdictions(): JurisdictionConfig[] {
  const northSanMateo =
    regionalCredentials(
      process.env.NEXT_PUBLIC_NORTH_SAN_MATEO_SUPABASE_URL,
      process.env.NEXT_PUBLIC_NORTH_SAN_MATEO_SUPABASE_ANON_KEY,
      process.env.NORTH_SAN_MATEO_SUPABASE_SERVICE_ROLE_KEY
    ) ||
    regionalCredentials(
      process.env.NEXT_PUBLIC_SAN_MATEO_COUNTY_SUPABASE_URL,
      process.env.NEXT_PUBLIC_SAN_MATEO_COUNTY_SUPABASE_ANON_KEY,
      process.env.SAN_MATEO_COUNTY_SUPABASE_SERVICE_ROLE_KEY
    );
  const southSanMateo = regionalCredentials(
    process.env.NEXT_PUBLIC_SOUTH_SAN_MATEO_SUPABASE_URL,
    process.env.NEXT_PUBLIC_SOUTH_SAN_MATEO_SUPABASE_ANON_KEY,
    process.env.SOUTH_SAN_MATEO_SUPABASE_SERVICE_ROLE_KEY
  );
  const santaClara =
    regionalCredentials(
      process.env.NEXT_PUBLIC_SANTA_CLARA_REGION_SUPABASE_URL,
      process.env.NEXT_PUBLIC_SANTA_CLARA_REGION_SUPABASE_ANON_KEY,
      process.env.SANTA_CLARA_REGION_SUPABASE_SERVICE_ROLE_KEY
    ) ||
    regionalCredentials(
      process.env.NEXT_PUBLIC_SANTA_CLARA_COUNTY_SUPABASE_URL,
      process.env.NEXT_PUBLIC_SANTA_CLARA_COUNTY_SUPABASE_ANON_KEY,
      process.env.SANTA_CLARA_COUNTY_SUPABASE_SERVICE_ROLE_KEY
    );
  const santaBarbara = regionalCredentials(
    process.env.NEXT_PUBLIC_SANTA_BARBARA_REGION_SUPABASE_URL,
    process.env.NEXT_PUBLIC_SANTA_BARBARA_REGION_SUPABASE_ANON_KEY,
    process.env.SANTA_BARBARA_REGION_SUPABASE_SERVICE_ROLE_KEY
  );

  return [
    {
      name: "Foster City",
      officialName: "City of Foster City",
      slug: "foster-city",
      regionSlug: "north-san-mateo",
      platform: "escribe",
      timezone: "America/Los_Angeles",
      sourceUrl:
        process.env.FOSTER_CITY_ESCRIBE_URL ||
        DEFAULT_FOSTER_CITY_ESCRIBE_URL,
      escribeUrl:
        process.env.FOSTER_CITY_ESCRIBE_URL ||
        DEFAULT_FOSTER_CITY_ESCRIBE_URL,
      publicCommentEmail: "publiccomment@fostercity.org",
      // The City's migration page assigns meetings after August 12 to eSCRIBE.
      // Earlier records were copied into eSCRIBE but remain PrimeGov archive records.
      escribeStartDate: "August 13, 2026",
      primegovUrl:
        process.env.FOSTER_CITY_PRIMEGOV_URL ||
        DEFAULT_FOSTER_CITY_PRIMEGOV_URL,
      supabaseUrl:
        northSanMateo?.url ||
        process.env.NEXT_PUBLIC_FOSTER_CITY_SUPABASE_URL ||
        process.env.NEXT_PUBLIC_SUPABASE_URL,
      supabaseAnonKey:
        northSanMateo?.anonKey ||
        process.env.NEXT_PUBLIC_FOSTER_CITY_SUPABASE_ANON_KEY ||
        process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
      supabaseServiceRoleKey:
        northSanMateo?.serviceRoleKey ||
        process.env.FOSTER_CITY_SUPABASE_SERVICE_ROLE_KEY ||
        process.env.SUPABASE_SERVICE_ROLE_KEY
    },
    {
      name: "San Mateo",
      officialName: "City of San Mateo",
      slug: "san-mateo-city",
      regionSlug: "north-san-mateo",
      platform: "primegov",
      timezone: "America/Los_Angeles",
      sourceUrl:
        process.env.SAN_MATEO_CITY_PRIMEGOV_URL || DEFAULT_SAN_MATEO_CITY_PRIMEGOV_URL,
      primegovUrl:
        process.env.SAN_MATEO_CITY_PRIMEGOV_URL || DEFAULT_SAN_MATEO_CITY_PRIMEGOV_URL,
      supabaseUrl:
        northSanMateo?.url ||
        process.env.NEXT_PUBLIC_SAN_MATEO_CITY_SUPABASE_URL,
      supabaseAnonKey:
        northSanMateo?.anonKey ||
        process.env.NEXT_PUBLIC_SAN_MATEO_CITY_SUPABASE_ANON_KEY,
      supabaseServiceRoleKey:
        northSanMateo?.serviceRoleKey ||
        process.env.SAN_MATEO_CITY_SUPABASE_SERVICE_ROLE_KEY
    },
    {
      name: "San Mateo County",
      officialName: "County of San Mateo",
      slug: "san-mateo-county",
      regionSlug: "north-san-mateo",
      platform: "legistar",
      timezone: "America/Los_Angeles",
      sourceUrl: DEFAULT_SAN_MATEO_COUNTY_LEGISTAR_URL,
      legistarUrl: DEFAULT_SAN_MATEO_COUNTY_LEGISTAR_URL,
      supabaseUrl:
        northSanMateo?.url ||
        process.env.NEXT_PUBLIC_SAN_MATEO_COUNTY_SUPABASE_URL,
      supabaseAnonKey:
        northSanMateo?.anonKey ||
        process.env.NEXT_PUBLIC_SAN_MATEO_COUNTY_SUPABASE_ANON_KEY,
      supabaseServiceRoleKey:
        northSanMateo?.serviceRoleKey ||
        process.env.SAN_MATEO_COUNTY_SUPABASE_SERVICE_ROLE_KEY
    },
    {
      name: "Mountain View",
      officialName: "City of Mountain View",
      slug: "mountain-view",
      regionSlug: "santa-clara",
      platform: "legistar",
      timezone: "America/Los_Angeles",
      sourceUrl: DEFAULT_MOUNTAIN_VIEW_LEGISTAR_URL,
      legistarUrl: DEFAULT_MOUNTAIN_VIEW_LEGISTAR_URL,
      supabaseUrl:
        santaClara?.url ||
        process.env.NEXT_PUBLIC_MOUNTAIN_VIEW_SUPABASE_URL,
      supabaseAnonKey:
        santaClara?.anonKey ||
        process.env.NEXT_PUBLIC_MOUNTAIN_VIEW_SUPABASE_ANON_KEY,
      supabaseServiceRoleKey:
        santaClara?.serviceRoleKey ||
        process.env.MOUNTAIN_VIEW_SUPABASE_SERVICE_ROLE_KEY
    },
    {
      name: "Santa Clara County",
      officialName: "County of Santa Clara",
      slug: "santa-clara-county",
      regionSlug: "santa-clara",
      platform: "iqm2",
      timezone: "America/Los_Angeles",
      sourceUrl:
        process.env.SANTA_CLARA_COUNTY_IQM2_URL || DEFAULT_SANTA_CLARA_COUNTY_IQM2_URL,
      iqm2Url:
        process.env.SANTA_CLARA_COUNTY_IQM2_URL || DEFAULT_SANTA_CLARA_COUNTY_IQM2_URL,
      supabaseUrl:
        santaClara?.url ||
        process.env.NEXT_PUBLIC_SANTA_CLARA_COUNTY_SUPABASE_URL,
      supabaseAnonKey:
        santaClara?.anonKey ||
        process.env.NEXT_PUBLIC_SANTA_CLARA_COUNTY_SUPABASE_ANON_KEY,
      supabaseServiceRoleKey:
        santaClara?.serviceRoleKey ||
        process.env.SANTA_CLARA_COUNTY_SUPABASE_SERVICE_ROLE_KEY
    },
    {
      name: "Los Altos",
      officialName: "City of Los Altos",
      slug: "los-altos",
      regionSlug: "santa-clara",
      platform: "civicclerk",
      timezone: "America/Los_Angeles",
      sourceUrl:
        process.env.LOS_ALTOS_CIVICCLERK_URL || DEFAULT_LOS_ALTOS_CIVICCLERK_URL,
      civicClerkUrl:
        process.env.LOS_ALTOS_CIVICCLERK_URL || DEFAULT_LOS_ALTOS_CIVICCLERK_URL,
      supabaseUrl: santaClara?.url,
      supabaseAnonKey: santaClara?.anonKey,
      supabaseServiceRoleKey: santaClara?.serviceRoleKey
    },
    {
      name: "Los Altos Hills",
      officialName: "Town of Los Altos Hills",
      slug: "los-altos-hills",
      regionSlug: "santa-clara",
      platform: "civicclerk",
      timezone: "America/Los_Angeles",
      sourceUrl:
        process.env.LOS_ALTOS_HILLS_CIVICCLERK_URL ||
        DEFAULT_LOS_ALTOS_HILLS_CIVICCLERK_URL,
      civicClerkUrl:
        process.env.LOS_ALTOS_HILLS_CIVICCLERK_URL ||
        DEFAULT_LOS_ALTOS_HILLS_CIVICCLERK_URL,
      supabaseUrl: santaClara?.url,
      supabaseAnonKey: santaClara?.anonKey,
      supabaseServiceRoleKey: santaClara?.serviceRoleKey
    },
    {
      name: "Los Altos School District",
      officialName: "Los Altos School District",
      slug: "los-altos-school-district",
      regionSlug: "santa-clara",
      platform: "simbli",
      timezone: "America/Los_Angeles",
      sourceUrl:
        process.env.LOS_ALTOS_SCHOOL_DISTRICT_SIMBLI_URL ||
        DEFAULT_LOS_ALTOS_SCHOOL_DISTRICT_SIMBLI_URL,
      simbliUrl:
        process.env.LOS_ALTOS_SCHOOL_DISTRICT_SIMBLI_URL ||
        DEFAULT_LOS_ALTOS_SCHOOL_DISTRICT_SIMBLI_URL,
      supabaseUrl: santaClara?.url,
      supabaseAnonKey: santaClara?.anonKey,
      supabaseServiceRoleKey: santaClara?.serviceRoleKey
    },
    {
      name: "MVLA High School District",
      officialName: "Mountain View Los Altos Union High School District",
      slug: "mvla-school-district",
      regionSlug: "santa-clara",
      platform: "ic-board",
      timezone: "America/Los_Angeles",
      sourceUrl: process.env.MVLA_IC_BOARD_URL || "https://mvlapub.ic-board.com/",
      meetingsUrl: "https://mvla.net/board-meeting-agendas-recordings-an",
      // MVLA attaches scanned warrant lists, election certificates and forms.
      ocrAgendaAttachments: true,
      supabaseUrl: santaClara?.url,
      supabaseAnonKey: santaClara?.anonKey,
      supabaseServiceRoleKey: santaClara?.serviceRoleKey
    },
    {
      name: "San Francisco",
      officialName: "City and County of San Francisco",
      slug: "san-francisco",
      regionSlug: "san-francisco",
      platform: "legistar",
      timezone: "America/Los_Angeles",
      sourceUrl: DEFAULT_SAN_FRANCISCO_LEGISTAR_URL,
      legistarUrl: DEFAULT_SAN_FRANCISCO_LEGISTAR_URL,
      supabaseUrl: process.env.NEXT_PUBLIC_SAN_FRANCISCO_SUPABASE_URL,
      supabaseAnonKey: process.env.NEXT_PUBLIC_SAN_FRANCISCO_SUPABASE_ANON_KEY,
      supabaseServiceRoleKey: process.env.SAN_FRANCISCO_SUPABASE_SERVICE_ROLE_KEY
    },
    {
      name: "Menlo Park",
      officialName: "City of Menlo Park",
      slug: "menlo-park",
      regionSlug: "south-san-mateo",
      platform: "official-site",
      timezone: "America/Los_Angeles",
      sourceUrl: DEFAULT_MENLO_PARK_AGENDAS_URL,
      officialSiteUrl: DEFAULT_MENLO_PARK_AGENDAS_URL,
      supabaseUrl:
        southSanMateo?.url ||
        process.env.NEXT_PUBLIC_MENLO_PARK_SUPABASE_URL,
      supabaseAnonKey:
        southSanMateo?.anonKey ||
        process.env.NEXT_PUBLIC_MENLO_PARK_SUPABASE_ANON_KEY,
      supabaseServiceRoleKey:
        southSanMateo?.serviceRoleKey ||
        process.env.MENLO_PARK_SUPABASE_SERVICE_ROLE_KEY
    },
    {
      name: "East Palo Alto",
      officialName: "City of East Palo Alto",
      slug: "east-palo-alto",
      regionSlug: "south-san-mateo",
      platform: "official-site",
      timezone: "America/Los_Angeles",
      sourceUrl:
        process.env.EAST_PALO_ALTO_AGENDA_URL || DEFAULT_EAST_PALO_ALTO_AGENDA_URL,
      officialSiteUrl:
        process.env.EAST_PALO_ALTO_AGENDA_URL || DEFAULT_EAST_PALO_ALTO_AGENDA_URL,
      meetingsUrl:
        process.env.EAST_PALO_ALTO_MEETINGS_URL || DEFAULT_EAST_PALO_ALTO_MEETINGS_URL,
      supabaseUrl: southSanMateo?.url,
      supabaseAnonKey: southSanMateo?.anonKey,
      supabaseServiceRoleKey: southSanMateo?.serviceRoleKey
    },
    {
      name: "Redwood City",
      officialName: "City of Redwood City",
      slug: "redwood-city",
      regionSlug: "south-san-mateo",
      platform: "agenda-online",
      timezone: "America/Los_Angeles",
      sourceUrl: DEFAULT_REDWOOD_CITY_AGENDA_ONLINE_URL,
      supabaseUrl: southSanMateo?.url,
      supabaseAnonKey: southSanMateo?.anonKey,
      supabaseServiceRoleKey: southSanMateo?.serviceRoleKey
    },
    {
      name: "Santa Barbara County",
      officialName: "County of Santa Barbara",
      slug: "santa-barbara-county",
      regionSlug: "santa-barbara",
      platform: "legistar",
      timezone: "America/Los_Angeles",
      sourceUrl: DEFAULT_SANTA_BARBARA_COUNTY_LEGISTAR_URL,
      legistarUrl: DEFAULT_SANTA_BARBARA_COUNTY_LEGISTAR_URL,
      legistarClient: "santabarbara",
      supabaseUrl: santaBarbara?.url,
      supabaseAnonKey: santaBarbara?.anonKey,
      supabaseServiceRoleKey: santaBarbara?.serviceRoleKey
    },
    {
      name: "Santa Maria", officialName: "City of Santa Maria", slug: "santa-maria",
      regionSlug: "santa-barbara", platform: "escribe", timezone: "America/Los_Angeles",
      sourceUrl: DEFAULT_SANTA_MARIA_ESCRIBE_URL, escribeUrl: DEFAULT_SANTA_MARIA_ESCRIBE_URL,
      publicCommentEmailByBody: {
        "City Council": "cityclerk@cityofsantamaria.org",
        "Planning Commission": "deady@cityofsantamaria.org",
        "Recreation and Parks Commission": "RP-Clerk@cityofsantamaria.org",
        "Block Grants Advisory Committee": "communityprograms@cityofsantamaria.org"
      },
      supabaseUrl: santaBarbara?.url, supabaseAnonKey: santaBarbara?.anonKey,
      supabaseServiceRoleKey: santaBarbara?.serviceRoleKey
    },
    {
      name: "Santa Barbara", officialName: "City of Santa Barbara", slug: "santa-barbara-city",
      regionSlug: "santa-barbara", platform: "official-site", timezone: "America/Los_Angeles",
      sourceUrl: DEFAULT_SANTA_BARBARA_CITY_ONBASE_URL, officialSiteUrl: DEFAULT_SANTA_BARBARA_CITY_ONBASE_URL,
      supabaseUrl: santaBarbara?.url, supabaseAnonKey: santaBarbara?.anonKey,
      supabaseServiceRoleKey: santaBarbara?.serviceRoleKey
    },
    {
      name: "Lompoc", officialName: "City of Lompoc", slug: "lompoc",
      regionSlug: "santa-barbara", platform: "official-site", timezone: "America/Los_Angeles",
      sourceUrl: DEFAULT_LOMPOC_MEETINGS_URL, officialSiteUrl: DEFAULT_LOMPOC_MEETINGS_URL,
      supabaseUrl: santaBarbara?.url, supabaseAnonKey: santaBarbara?.anonKey,
      supabaseServiceRoleKey: santaBarbara?.serviceRoleKey
    },
    {
      name: "Goleta", officialName: "City of Goleta", slug: "goleta",
      regionSlug: "santa-barbara", platform: "legistar", timezone: "America/Los_Angeles",
      sourceUrl: DEFAULT_GOLETA_LEGISTAR_URL, legistarUrl: DEFAULT_GOLETA_LEGISTAR_URL,
      legistarClient: "goleta", supabaseUrl: santaBarbara?.url,
      supabaseAnonKey: santaBarbara?.anonKey, supabaseServiceRoleKey: santaBarbara?.serviceRoleKey
    },
    {
      name: "Carpinteria", officialName: "City of Carpinteria", slug: "carpinteria",
      regionSlug: "santa-barbara", platform: "civicclerk", timezone: "America/Los_Angeles",
      sourceUrl: DEFAULT_CARPINTERIA_CIVICCLERK_URL, civicClerkUrl: DEFAULT_CARPINTERIA_CIVICCLERK_URL,
      supabaseUrl: santaBarbara?.url, supabaseAnonKey: santaBarbara?.anonKey,
      supabaseServiceRoleKey: santaBarbara?.serviceRoleKey
    },
    {
      name: "Guadalupe", officialName: "City of Guadalupe", slug: "guadalupe",
      regionSlug: "santa-barbara", platform: "official-site", timezone: "America/Los_Angeles",
      sourceUrl: DEFAULT_GUADALUPE_AGENDAS_URL, officialSiteUrl: DEFAULT_GUADALUPE_AGENDAS_URL,
      supabaseUrl: santaBarbara?.url, supabaseAnonKey: santaBarbara?.anonKey,
      supabaseServiceRoleKey: santaBarbara?.serviceRoleKey
    },
    {
      name: "Solvang", officialName: "City of Solvang", slug: "solvang",
      regionSlug: "santa-barbara", platform: "primegov", timezone: "America/Los_Angeles",
      sourceUrl: DEFAULT_SOLVANG_PRIMEGOV_URL, primegovUrl: DEFAULT_SOLVANG_PRIMEGOV_URL,
      supabaseUrl: santaBarbara?.url, supabaseAnonKey: santaBarbara?.anonKey,
      supabaseServiceRoleKey: santaBarbara?.serviceRoleKey
    }
  ];
}

export function usesRegionalSupabase(jurisdiction: JurisdictionConfig) {
  if (jurisdiction.regionSlug === "north-san-mateo") {
    return Boolean(
      regionalCredentials(
        process.env.NEXT_PUBLIC_NORTH_SAN_MATEO_SUPABASE_URL,
        process.env.NEXT_PUBLIC_NORTH_SAN_MATEO_SUPABASE_ANON_KEY,
        process.env.NORTH_SAN_MATEO_SUPABASE_SERVICE_ROLE_KEY
      ) ||
        regionalCredentials(
          process.env.NEXT_PUBLIC_SAN_MATEO_COUNTY_SUPABASE_URL,
          process.env.NEXT_PUBLIC_SAN_MATEO_COUNTY_SUPABASE_ANON_KEY,
          process.env.SAN_MATEO_COUNTY_SUPABASE_SERVICE_ROLE_KEY
        )
    );
  }
  if (jurisdiction.regionSlug === "south-san-mateo") {
    return Boolean(
      regionalCredentials(
        process.env.NEXT_PUBLIC_SOUTH_SAN_MATEO_SUPABASE_URL,
        process.env.NEXT_PUBLIC_SOUTH_SAN_MATEO_SUPABASE_ANON_KEY,
        process.env.SOUTH_SAN_MATEO_SUPABASE_SERVICE_ROLE_KEY
      )
    );
  }
  if (jurisdiction.regionSlug === "santa-clara") {
    return Boolean(
      regionalCredentials(
        process.env.NEXT_PUBLIC_SANTA_CLARA_REGION_SUPABASE_URL,
        process.env.NEXT_PUBLIC_SANTA_CLARA_REGION_SUPABASE_ANON_KEY,
        process.env.SANTA_CLARA_REGION_SUPABASE_SERVICE_ROLE_KEY
      )
    );
  }
  if (jurisdiction.regionSlug === "santa-barbara") {
    return Boolean(
      regionalCredentials(
        process.env.NEXT_PUBLIC_SANTA_BARBARA_REGION_SUPABASE_URL,
        process.env.NEXT_PUBLIC_SANTA_BARBARA_REGION_SUPABASE_ANON_KEY,
        process.env.SANTA_BARBARA_REGION_SUPABASE_SERVICE_ROLE_KEY
      )
    );
  }
  if (jurisdiction.regionSlug === "san-francisco") {
    return Boolean(
      regionalCredentials(
        process.env.NEXT_PUBLIC_SAN_FRANCISCO_SUPABASE_URL,
        process.env.NEXT_PUBLIC_SAN_FRANCISCO_SUPABASE_ANON_KEY,
        process.env.SAN_FRANCISCO_SUPABASE_SERVICE_ROLE_KEY
      )
    );
  }
  return false;
}

export function getPublicJurisdictionOptions(): JurisdictionPublicOption[] {
  return PUBLIC_JURISDICTION_OPTIONS;
}

export function isSchoolDistrictJurisdiction(slug: string | null | undefined) {
  const publicSlug = slug === "san-mateo-city" ? "san-mateo" : slug;
  return PUBLIC_JURISDICTION_OPTIONS.some(
    (jurisdiction) =>
      jurisdiction.slug === publicSlug && jurisdiction.kind === "school-district"
  );
}

export function getDefaultJurisdiction() {
  const jurisdiction = getJurisdictionBySlug("san-mateo-city");
  if (!jurisdiction) throw new Error("Default jurisdiction san-mateo-city is not configured.");
  return jurisdiction;
}

export function getJurisdictionBySlug(slug: string | null | undefined) {
  const internalSlug = toInternalJurisdictionSlug(slug);
  return getJurisdictions().find((jurisdiction) => jurisdiction.slug === internalSlug) || null;
}

export function requireValidJurisdictionSlug(
  slug: string | null | undefined
): JurisdictionSelection {
  slug = toInternalJurisdictionSlug(slug);
  if (slug === ALL_JURISDICTIONS_SLUG) return ALL_JURISDICTIONS_SLUG;
  if (
    slug === "foster-city" ||
    slug === "san-mateo-city" ||
    slug === "san-mateo-county" ||
    slug === "santa-clara-county" ||
    slug === "mountain-view" ||
    slug === "los-altos" ||
    slug === "los-altos-hills" ||
    slug === "los-altos-school-district" ||
    slug === "mvla-school-district" ||
    slug === "santa-barbara-county" ||
    slug === "santa-maria" ||
    slug === "santa-barbara-city" ||
    slug === "lompoc" ||
    slug === "goleta" ||
    slug === "carpinteria" ||
    slug === "guadalupe" ||
    slug === "solvang" ||
    slug === "san-francisco" ||
    slug === "menlo-park" ||
    slug === "east-palo-alto" ||
    slug === "redwood-city"
  ) {
    return slug;
  }
  throw new Error(`Invalid jurisdiction slug: ${String(slug || "")}`);
}

export function normalizeJurisdictionSelection(
  slug: string | null | undefined
): JurisdictionSelection {
  try {
    return requireValidJurisdictionSlug(slug || getDefaultJurisdiction().slug);
  } catch {
    return getDefaultJurisdiction().slug;
  }
}

export function getJurisdictionLabel(
  slug: JurisdictionSelection,
  locale: "en" | "es" = "en"
) {
  if (slug === ALL_JURISDICTIONS_SLUG) {
    return locale === "es" ? SPANISH_JURISDICTION_LABELS[ALL_JURISDICTIONS_SLUG] : "All";
  }
  if (locale === "es") {
    const spanish = SPANISH_JURISDICTION_LABELS[slug];
    if (spanish) return spanish;
  }
  return getJurisdictionBySlug(slug)?.name || "Foster City";
}

export function getJurisdictionSlugFromRow(
  value: string | null | undefined
): JurisdictionSlug {
  return KNOWN_JURISDICTION_SLUGS.includes(value as JurisdictionSlug)
    ? (value as JurisdictionSlug)
    : "foster-city";
}

function missingConfigMessage(jurisdiction: JurisdictionConfig, scope: "public" | "service") {
  if (jurisdiction.slug === "san-mateo-county") {
    if (scope === "service") {
      return "San Mateo County Supabase configuration is missing. Set NEXT_PUBLIC_SAN_MATEO_COUNTY_SUPABASE_URL, NEXT_PUBLIC_SAN_MATEO_COUNTY_SUPABASE_ANON_KEY, and SAN_MATEO_COUNTY_SUPABASE_SERVICE_ROLE_KEY.";
    }

    return "San Mateo County public Supabase configuration is missing. Set NEXT_PUBLIC_SAN_MATEO_COUNTY_SUPABASE_URL and NEXT_PUBLIC_SAN_MATEO_COUNTY_SUPABASE_ANON_KEY.";
  }

  if (jurisdiction.slug === "santa-clara-county") {
    return "Santa Clara County Supabase configuration is missing. Set NEXT_PUBLIC_SANTA_CLARA_COUNTY_SUPABASE_URL, NEXT_PUBLIC_SANTA_CLARA_COUNTY_SUPABASE_ANON_KEY, and SANTA_CLARA_COUNTY_SUPABASE_SERVICE_ROLE_KEY.";
  }

  if (jurisdiction.slug === "mountain-view") {
    return scope === "service"
      ? "Mountain View Supabase configuration is missing. Set NEXT_PUBLIC_MOUNTAIN_VIEW_SUPABASE_URL, NEXT_PUBLIC_MOUNTAIN_VIEW_SUPABASE_ANON_KEY, and MOUNTAIN_VIEW_SUPABASE_SERVICE_ROLE_KEY."
      : "Mountain View public Supabase configuration is missing. Set NEXT_PUBLIC_MOUNTAIN_VIEW_SUPABASE_URL and NEXT_PUBLIC_MOUNTAIN_VIEW_SUPABASE_ANON_KEY.";
  }

  if (
    jurisdiction.slug === "los-altos" ||
    jurisdiction.slug === "los-altos-hills" ||
    jurisdiction.slug === "los-altos-school-district" ||
    jurisdiction.slug === "mvla-school-district"
  ) {
    return SANTA_CLARA_REGION_MISSING_SUPABASE_CONFIG_MESSAGE;
  }

  if (jurisdiction.regionSlug === "santa-barbara") {
    return SANTA_BARBARA_REGION_MISSING_SUPABASE_CONFIG_MESSAGE;
  }

  if (jurisdiction.slug === "san-francisco") {
    return SAN_FRANCISCO_MISSING_SUPABASE_CONFIG_MESSAGE;
  }

  if (jurisdiction.slug === "menlo-park") {
    return MENLO_PARK_MISSING_SUPABASE_CONFIG_MESSAGE;
  }

  if (jurisdiction.slug === "east-palo-alto" || jurisdiction.slug === "redwood-city") {
    return SOUTH_SAN_MATEO_REGION_MISSING_SUPABASE_CONFIG_MESSAGE;
  }

  if (jurisdiction.slug === "san-mateo-city") {
    if (scope === "service") {
      return "San Mateo Supabase configuration is missing. Set NEXT_PUBLIC_SAN_MATEO_CITY_SUPABASE_URL, NEXT_PUBLIC_SAN_MATEO_CITY_SUPABASE_ANON_KEY, and SAN_MATEO_CITY_SUPABASE_SERVICE_ROLE_KEY.";
    }

    return "San Mateo public Supabase configuration is missing. Set NEXT_PUBLIC_SAN_MATEO_CITY_SUPABASE_URL and NEXT_PUBLIC_SAN_MATEO_CITY_SUPABASE_ANON_KEY.";
  }

  if (scope === "service") {
    return "Foster City Supabase configuration is missing. Set NEXT_PUBLIC_FOSTER_CITY_SUPABASE_URL, NEXT_PUBLIC_FOSTER_CITY_SUPABASE_ANON_KEY, and FOSTER_CITY_SUPABASE_SERVICE_ROLE_KEY, or keep the default NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_ANON_KEY, and SUPABASE_SERVICE_ROLE_KEY.";
  }

  return "Foster City public Supabase configuration is missing. Set NEXT_PUBLIC_FOSTER_CITY_SUPABASE_URL and NEXT_PUBLIC_FOSTER_CITY_SUPABASE_ANON_KEY, or keep the default NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY.";
}

function requireJurisdiction(slug: string | null | undefined): JurisdictionConfig {
  const validSlug = requireValidJurisdictionSlug(slug);
  if (validSlug === ALL_JURISDICTIONS_SLUG) {
    throw new Error("A concrete jurisdiction slug is required.");
  }

  const jurisdiction = getJurisdictionBySlug(validSlug);
  if (!jurisdiction) throw new Error(`Unknown jurisdiction slug: ${validSlug}`);
  return jurisdiction;
}

function requirePublicConfig(jurisdiction: JurisdictionConfig) {
  if (!jurisdiction.supabaseUrl || !jurisdiction.supabaseAnonKey) {
    throw new Error(missingConfigMessage(jurisdiction, "public"));
  }

  return {
    url: jurisdiction.supabaseUrl,
    anonKey: jurisdiction.supabaseAnonKey
  };
}

function jwtRole(key: string) {
  const payload = key.split(".")[1];
  if (!payload) return null;

  try {
    const base64 = payload.replace(/-/g, "+").replace(/_/g, "/");
    const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, "=");
    const parsed = JSON.parse(globalThis.atob(padded)) as { role?: unknown };
    return typeof parsed.role === "string" ? parsed.role : null;
  } catch {
    return null;
  }
}

export function assertValidServiceRoleCredential(
  jurisdictionName: string,
  anonKey: string,
  serviceRoleKey: string
) {
  const role = jwtRole(serviceRoleKey);
  if (serviceRoleKey === anonKey || role === "anon" || role === "authenticated") {
    throw new Error(
      `${jurisdictionName} service-role credential is invalid: it is an anon/authenticated key. Configure the Supabase service_role key (or an sb_secret_ key), not the anon key.`
    );
  }
}

function requireServiceConfig(jurisdiction: JurisdictionConfig) {
  if (
    !jurisdiction.supabaseUrl ||
    !jurisdiction.supabaseAnonKey ||
    !jurisdiction.supabaseServiceRoleKey
  ) {
    throw new Error(missingConfigMessage(jurisdiction, "service"));
  }

  assertValidServiceRoleCredential(
    jurisdiction.name,
    jurisdiction.supabaseAnonKey,
    jurisdiction.supabaseServiceRoleKey
  );

  return {
    url: jurisdiction.supabaseUrl,
    anonKey: jurisdiction.supabaseAnonKey,
    serviceRoleKey: jurisdiction.supabaseServiceRoleKey
  };
}

function createSupabaseClient(url: string, key: string) {
  return createClient(url, key, {
    auth: {
      autoRefreshToken: false,
      detectSessionInUrl: false,
      persistSession: false
    }
  });
}

export function getPublicSupabaseClientForJurisdiction(slug: string | null | undefined) {
  const jurisdiction = requireJurisdiction(slug);
  const existing = publicClients.get(jurisdiction.slug);
  if (existing) return existing;

  const { url, anonKey } = requirePublicConfig(jurisdiction);
  const client = createSupabaseClient(url, anonKey);
  publicClients.set(jurisdiction.slug, client);
  return client;
}

export function getServiceSupabaseClientForJurisdiction(slug: string | null | undefined) {
  const jurisdiction = requireJurisdiction(slug);
  const existing = serviceClients.get(jurisdiction.slug);
  if (existing) return existing;

  const { url, serviceRoleKey } = requireServiceConfig(jurisdiction);
  const client = createSupabaseClient(url, serviceRoleKey);
  serviceClients.set(jurisdiction.slug, client);
  return client;
}

export function getAllPublicSupabaseClients() {
  const visibleSlugs = new Set(PUBLIC_JURISDICTION_OPTIONS.map((option) => option.slug));
  return getJurisdictions().filter((jurisdiction) =>
    visibleSlugs.has(toPublicJurisdictionSlug(jurisdiction.slug))
  ).flatMap((jurisdiction) => {
    try {
      return [
        {
          jurisdiction,
          supabase: getPublicSupabaseClientForJurisdiction(jurisdiction.slug)
        }
      ];
    } catch {
      return [];
    }
  });
}

export function getAllServiceSupabaseClients() {
  const visibleSlugs = new Set(PUBLIC_JURISDICTION_OPTIONS.map((option) => option.slug));
  return getJurisdictions().filter((jurisdiction) =>
    visibleSlugs.has(toPublicJurisdictionSlug(jurisdiction.slug))
  ).flatMap((jurisdiction) => {
    try {
      return [
        {
          jurisdiction,
          supabase: getServiceSupabaseClientForJurisdiction(jurisdiction.slug)
        }
      ];
    } catch {
      return [];
    }
  });
}

export function getPublicSupabaseClientsForSelection(selection: JurisdictionSelection) {
  if (selection === ALL_JURISDICTIONS_SLUG) return getAllPublicSupabaseClients();
  const jurisdiction = requireJurisdiction(selection);
  return [
    {
      jurisdiction,
      supabase: getPublicSupabaseClientForJurisdiction(jurisdiction.slug)
    }
  ];
}

export function getServiceSupabaseClientsForSelection(selection: JurisdictionSelection) {
  if (selection === ALL_JURISDICTIONS_SLUG) return getAllServiceSupabaseClients();
  const jurisdiction = requireJurisdiction(selection);
  return [
    {
      jurisdiction,
      supabase: getServiceSupabaseClientForJurisdiction(jurisdiction.slug)
    }
  ];
}

export type JurisdictionProject = {
  /** Every selected jurisdiction whose rows live in this one Supabase project. */
  jurisdictions: JurisdictionConfig[];
  supabase: SupabaseClient;
};

/**
 * Twenty public jurisdictions share five Supabase projects -- the Santa Clara region
 * alone holds five of them. Fanning a query out per jurisdiction therefore sends
 * one database five separate round trips to answer one question, and a single
 * "all jurisdictions" homepage render was measured at 109 round trips. Grouping
 * by project lets a caller ask each database once with
 * `in("jurisdiction_slug", slugs)`.
 *
 * Only safe for queries whose limits are not per-jurisdiction: counts,
 * aggregates, and unbounded lists. The homepage card preview deliberately draws
 * a fixed-size pool from every jurisdiction so that a busy one cannot crowd out
 * the rest, so it has to keep fanning out.
 *
 * The grouping key comes from the config rather than the client, because
 * supabase-js does not expose its URL as public API.
 */
function groupClientsByProject(
  clients: { jurisdiction: JurisdictionConfig; supabase: SupabaseClient }[]
): JurisdictionProject[] {
  const projects = new Map<string, JurisdictionProject>();

  for (const { jurisdiction, supabase } of clients) {
    const key = jurisdiction.supabaseUrl || jurisdiction.slug;
    const existing = projects.get(key);

    if (existing) {
      existing.jurisdictions.push(jurisdiction);
      continue;
    }

    projects.set(key, { jurisdictions: [jurisdiction], supabase });
  }

  return [...projects.values()];
}

export function getPublicSupabaseProjectsForSelection(selection: JurisdictionSelection) {
  return groupClientsByProject(getPublicSupabaseClientsForSelection(selection));
}

export function getServiceSupabaseProjectsForSelection(selection: JurisdictionSelection) {
  return groupClientsByProject(getServiceSupabaseClientsForSelection(selection));
}
