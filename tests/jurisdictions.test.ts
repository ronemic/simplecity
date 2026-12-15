import assert from "node:assert/strict";
import test from "node:test";
import {
  assertValidServiceRoleCredential,
  getDefaultJurisdiction,
  getJurisdictionBySlug,
  getPublicJurisdictionOptions,
  getServiceSupabaseClientForJurisdiction,
  isSchoolDistrictJurisdiction,
  normalizeJurisdictionSelection,
  requireValidJurisdictionSlug,
  SAN_FRANCISCO_MISSING_SUPABASE_CONFIG_MESSAGE,
  SANTA_CLARA_REGION_MISSING_SUPABASE_CONFIG_MESSAGE,
  toPublicJurisdictionSlug
} from "../lib/config/jurisdictions";

function testJwt(role: string) {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${encode({ alg: "HS256", typ: "JWT" })}.${encode({ role })}.signature`;
}

test("the first-time jurisdiction defaults to San Mateo in data and navigation", () => {
  const defaultJurisdiction = getDefaultJurisdiction();

  assert.equal(defaultJurisdiction.slug, "san-mateo-city");
  assert.equal(normalizeJurisdictionSelection(undefined), "san-mateo-city");
  assert.equal(toPublicJurisdictionSlug(defaultJurisdiction.slug), "san-mateo");
});

test("Foster City uses eSCRIBE while retaining its PrimeGov archive", () => {
  const fosterCity = getJurisdictionBySlug("foster-city");

  assert.equal(fosterCity?.platform, "escribe");
  assert.equal(fosterCity?.sourceUrl, "https://pub-fostercity.escribemeetings.com/");
  assert.equal(fosterCity?.escribeUrl, "https://pub-fostercity.escribemeetings.com/");
  assert.equal(fosterCity?.escribeStartDate, "August 13, 2026");
  assert.equal(fosterCity?.primegovUrl, "https://fostercity.primegov.com/public/portal");
});

test("rejects an anon key configured as a pipeline service-role credential", () => {
  const anonKey = testJwt("anon");
  assert.throws(
    () => assertValidServiceRoleCredential("Santa Barbara County", anonKey, anonKey),
    /service-role credential is invalid.*anon\/authenticated key/i
  );
  assert.throws(
    () =>
      assertValidServiceRoleCredential(
        "Santa Barbara County",
        testJwt("anon"),
        testJwt("authenticated")
      ),
    /service-role credential is invalid/i
  );
  assert.doesNotThrow(() =>
    assertValidServiceRoleCredential(
      "Santa Barbara County",
      testJwt("anon"),
      testJwt("service_role")
    )
  );
  assert.doesNotThrow(() =>
    assertValidServiceRoleCredential(
      "Santa Barbara County",
      testJwt("anon"),
      "sb_secret_example"
    )
  );
});

test("groups alphabetized cities beneath their clickable counties", () => {
  const options = getPublicJurisdictionOptions();

  assert.deepEqual(
    options
      .filter((jurisdiction) => jurisdiction.parentCountySlug === "san-mateo-county")
      .map((jurisdiction) => jurisdiction.slug),
    ["east-palo-alto", "foster-city", "menlo-park", "redwood-city", "san-mateo"]
  );
  assert.deepEqual(
    options
      .filter(
        (jurisdiction) =>
          jurisdiction.parentCountySlug === "santa-clara-county" &&
          jurisdiction.kind !== "school-district"
      )
      .map((jurisdiction) => jurisdiction.slug),
    ["los-altos", "los-altos-hills", "mountain-view"]
  );
  assert.deepEqual(
    options
      .filter((jurisdiction) => jurisdiction.kind === "school-district")
      .map((jurisdiction) => jurisdiction.slug),
    ["los-altos-school-district", "mvla-school-district"]
  );
  assert.equal(
    options.find((jurisdiction) => jurisdiction.slug === "san-mateo-county")?.parentCountySlug,
    undefined
  );
});

test("Mountain View is a valid Legistar jurisdiction", () => {
  const mountainView = getJurisdictionBySlug("mountain-view");

  assert.equal(requireValidJurisdictionSlug("mountain-view"), "mountain-view");
  assert.equal(mountainView?.name, "Mountain View");
  assert.equal(mountainView?.platform, "legistar");
  assert.equal(mountainView?.sourceUrl, "https://mountainview.legistar.com/Calendar.aspx");
  assert.equal(toPublicJurisdictionSlug("mountain-view"), "mountain-view");
  assert.ok(
    getPublicJurisdictionOptions().some(
      (option) => option.slug === "mountain-view" && option.name === "Mountain View"
    )
  );
});

test("San Francisco is a valid Legistar jurisdiction", () => {
  const sanFrancisco = getJurisdictionBySlug("san-francisco");

  assert.equal(requireValidJurisdictionSlug("san-francisco"), "san-francisco");
  assert.equal(sanFrancisco?.name, "San Francisco");
  assert.equal(sanFrancisco?.officialName, "City and County of San Francisco");
  assert.equal(sanFrancisco?.platform, "legistar");
  assert.equal(sanFrancisco?.timezone, "America/Los_Angeles");
  assert.equal(sanFrancisco?.sourceUrl, "https://sfgov.legistar.com/Calendar.aspx");
  assert.equal(sanFrancisco?.legistarUrl, "https://sfgov.legistar.com/Calendar.aspx");
  assert.equal(toPublicJurisdictionSlug("san-francisco"), "san-francisco");
  assert.ok(
    getPublicJurisdictionOptions().some(
      (option) => option.slug === "san-francisco" && option.name === "San Francisco"
    )
  );
});

test("Santa Barbara County is an API-backed Legistar jurisdiction", () => {
  const jurisdiction = getJurisdictionBySlug("santa-barbara-county");

  assert.equal(requireValidJurisdictionSlug("santa-barbara-county"), "santa-barbara-county");
  assert.equal(jurisdiction?.name, "Santa Barbara County");
  assert.equal(jurisdiction?.officialName, "County of Santa Barbara");
  assert.equal(jurisdiction?.regionSlug, "santa-barbara");
  assert.equal(jurisdiction?.platform, "legistar");
  assert.equal(jurisdiction?.legistarClient, "santabarbara");
  assert.equal(jurisdiction?.sourceUrl, "https://santabarbara.legistar.com/Calendar.aspx");
  assert.ok(
    getPublicJurisdictionOptions().some(
      (option) =>
        option.slug === "santa-barbara-county" && option.name === "Santa Barbara County"
    )
  );
  const options = getPublicJurisdictionOptions();
  const santaBarbaraIndex = options.findIndex(
    (option) => option.slug === "santa-barbara-county"
  );
  assert.equal(options[santaBarbaraIndex + 1]?.slug, "santa-maria");
});

test("Los Altos is a valid CivicClerk jurisdiction in the Santa Clara region", () => {
  const losAltos = getJurisdictionBySlug("los-altos");

  assert.equal(requireValidJurisdictionSlug("los-altos"), "los-altos");
  assert.equal(losAltos?.name, "Los Altos");
  assert.equal(losAltos?.officialName, "City of Los Altos");
  assert.equal(losAltos?.platform, "civicclerk");
  assert.equal(losAltos?.regionSlug, "santa-clara");
  assert.equal(losAltos?.timezone, "America/Los_Angeles");
  assert.equal(losAltos?.sourceUrl, "https://losaltosca.portal.civicclerk.com/");
  assert.equal(toPublicJurisdictionSlug("los-altos"), "los-altos");
  assert.ok(
    getPublicJurisdictionOptions().some(
      (option) => option.slug === "los-altos" && option.name === "Los Altos"
    )
  );
});

test("Los Altos Hills is a valid CivicClerk jurisdiction in the Santa Clara region", () => {
  const losAltosHills = getJurisdictionBySlug("los-altos-hills");

  assert.equal(requireValidJurisdictionSlug("los-altos-hills"), "los-altos-hills");
  assert.equal(losAltosHills?.name, "Los Altos Hills");
  assert.equal(losAltosHills?.officialName, "Town of Los Altos Hills");
  assert.equal(losAltosHills?.platform, "civicclerk");
  assert.equal(losAltosHills?.regionSlug, "santa-clara");
  assert.equal(losAltosHills?.timezone, "America/Los_Angeles");
  assert.equal(
    losAltosHills?.sourceUrl,
    "https://losaltoshillsca.portal.civicclerk.com/"
  );
  assert.equal(toPublicJurisdictionSlug("los-altos-hills"), "los-altos-hills");
});

test("Los Altos School District is a distinct Simbli jurisdiction in the Santa Clara region", () => {
  const district = getJurisdictionBySlug("los-altos-school-district");
  const options = getPublicJurisdictionOptions();
  const optionIndex = options.findIndex(
    (option) => option.slug === "los-altos-school-district"
  );

  assert.equal(
    requireValidJurisdictionSlug("los-altos-school-district"),
    "los-altos-school-district"
  );
  assert.equal(district?.name, "Los Altos School District");
  assert.equal(district?.officialName, "Los Altos School District");
  assert.equal(district?.platform, "simbli");
  assert.equal(district?.regionSlug, "santa-clara");
  assert.equal(district?.timezone, "America/Los_Angeles");
  assert.equal(
    district?.sourceUrl,
    "https://simbli.eboardsolutions.com/SB_Meetings/SB_MeetingListing.aspx?S=36030305"
  );
  assert.equal(district?.simbliUrl, district?.sourceUrl);
  assert.equal(toPublicJurisdictionSlug("los-altos-school-district"), "los-altos-school-district");
  assert.equal(options[optionIndex]?.parentCountySlug, "santa-clara-county");
  assert.equal(options[optionIndex]?.kind, "school-district");
  assert.equal(options[optionIndex - 1]?.slug, "solvang");
  assert.equal(options[optionIndex + 1]?.slug, "mvla-school-district");
  assert.equal(isSchoolDistrictJurisdiction("los-altos-school-district"), true);
  assert.equal(isSchoolDistrictJurisdiction("los-altos"), false);
});

test("Los Altos jurisdictions use only Santa Clara regional Supabase credentials", () => {
  const previous = {
    url: process.env.NEXT_PUBLIC_SANTA_CLARA_REGION_SUPABASE_URL,
    anonKey: process.env.NEXT_PUBLIC_SANTA_CLARA_REGION_SUPABASE_ANON_KEY,
    serviceRoleKey: process.env.SANTA_CLARA_REGION_SUPABASE_SERVICE_ROLE_KEY
  };

  process.env.NEXT_PUBLIC_SANTA_CLARA_REGION_SUPABASE_URL = "https://santa-clara.example.test";
  process.env.NEXT_PUBLIC_SANTA_CLARA_REGION_SUPABASE_ANON_KEY = "regional-anon-key";
  process.env.SANTA_CLARA_REGION_SUPABASE_SERVICE_ROLE_KEY = "regional-service-key";

  try {
    for (const slug of [
      "los-altos",
      "los-altos-hills",
      "los-altos-school-district",
      "mvla-school-district"
    ] as const) {
      const jurisdiction = getJurisdictionBySlug(slug);
      assert.equal(jurisdiction?.supabaseUrl, "https://santa-clara.example.test");
      assert.equal(jurisdiction?.supabaseAnonKey, "regional-anon-key");
      assert.equal(jurisdiction?.supabaseServiceRoleKey, "regional-service-key");
    }
  } finally {
    if (previous.url === undefined) delete process.env.NEXT_PUBLIC_SANTA_CLARA_REGION_SUPABASE_URL;
    else process.env.NEXT_PUBLIC_SANTA_CLARA_REGION_SUPABASE_URL = previous.url;
    if (previous.anonKey === undefined) delete process.env.NEXT_PUBLIC_SANTA_CLARA_REGION_SUPABASE_ANON_KEY;
    else process.env.NEXT_PUBLIC_SANTA_CLARA_REGION_SUPABASE_ANON_KEY = previous.anonKey;
    if (previous.serviceRoleKey === undefined) delete process.env.SANTA_CLARA_REGION_SUPABASE_SERVICE_ROLE_KEY;
    else process.env.SANTA_CLARA_REGION_SUPABASE_SERVICE_ROLE_KEY = previous.serviceRoleKey;
  }
});

test("Los Altos reports missing Santa Clara regional configuration", () => {
  const previous = {
    url: process.env.NEXT_PUBLIC_SANTA_CLARA_REGION_SUPABASE_URL,
    anonKey: process.env.NEXT_PUBLIC_SANTA_CLARA_REGION_SUPABASE_ANON_KEY,
    serviceRoleKey: process.env.SANTA_CLARA_REGION_SUPABASE_SERVICE_ROLE_KEY
  };
  delete process.env.NEXT_PUBLIC_SANTA_CLARA_REGION_SUPABASE_URL;
  delete process.env.NEXT_PUBLIC_SANTA_CLARA_REGION_SUPABASE_ANON_KEY;
  delete process.env.SANTA_CLARA_REGION_SUPABASE_SERVICE_ROLE_KEY;

  try {
    assert.throws(
      () => getServiceSupabaseClientForJurisdiction("los-altos"),
      (error) =>
        error instanceof Error &&
        error.message === SANTA_CLARA_REGION_MISSING_SUPABASE_CONFIG_MESSAGE
    );
    assert.throws(
      () => getServiceSupabaseClientForJurisdiction("los-altos-school-district"),
      (error) =>
        error instanceof Error &&
        error.message === SANTA_CLARA_REGION_MISSING_SUPABASE_CONFIG_MESSAGE
    );
  } finally {
    if (previous.url === undefined) delete process.env.NEXT_PUBLIC_SANTA_CLARA_REGION_SUPABASE_URL;
    else process.env.NEXT_PUBLIC_SANTA_CLARA_REGION_SUPABASE_URL = previous.url;
    if (previous.anonKey === undefined) delete process.env.NEXT_PUBLIC_SANTA_CLARA_REGION_SUPABASE_ANON_KEY;
    else process.env.NEXT_PUBLIC_SANTA_CLARA_REGION_SUPABASE_ANON_KEY = previous.anonKey;
    if (previous.serviceRoleKey === undefined) delete process.env.SANTA_CLARA_REGION_SUPABASE_SERVICE_ROLE_KEY;
    else process.env.SANTA_CLARA_REGION_SUPABASE_SERVICE_ROLE_KEY = previous.serviceRoleKey;
  }
});

test("regional credentials route jurisdictions without changing their public identity", () => {
  const previous = {
    url: process.env.NEXT_PUBLIC_NORTH_SAN_MATEO_SUPABASE_URL,
    anonKey: process.env.NEXT_PUBLIC_NORTH_SAN_MATEO_SUPABASE_ANON_KEY,
    serviceRoleKey: process.env.NORTH_SAN_MATEO_SUPABASE_SERVICE_ROLE_KEY
  };

  process.env.NEXT_PUBLIC_NORTH_SAN_MATEO_SUPABASE_URL = "https://north-san-mateo.example.test";
  process.env.NEXT_PUBLIC_NORTH_SAN_MATEO_SUPABASE_ANON_KEY = "regional-anon-key";
  process.env.NORTH_SAN_MATEO_SUPABASE_SERVICE_ROLE_KEY = "regional-service-key";

  try {
    for (const slug of ["foster-city", "san-mateo-city", "san-mateo-county"] as const) {
      const jurisdiction = getJurisdictionBySlug(slug);
      assert.equal(jurisdiction?.slug, slug);
      assert.equal(jurisdiction?.regionSlug, "north-san-mateo");
      assert.equal(jurisdiction?.supabaseUrl, "https://north-san-mateo.example.test");
    }
  } finally {
    if (previous.url === undefined) delete process.env.NEXT_PUBLIC_NORTH_SAN_MATEO_SUPABASE_URL;
    else process.env.NEXT_PUBLIC_NORTH_SAN_MATEO_SUPABASE_URL = previous.url;
    if (previous.anonKey === undefined) {
      delete process.env.NEXT_PUBLIC_NORTH_SAN_MATEO_SUPABASE_ANON_KEY;
    } else {
      process.env.NEXT_PUBLIC_NORTH_SAN_MATEO_SUPABASE_ANON_KEY = previous.anonKey;
    }
    if (previous.serviceRoleKey === undefined) {
      delete process.env.NORTH_SAN_MATEO_SUPABASE_SERVICE_ROLE_KEY;
    } else {
      process.env.NORTH_SAN_MATEO_SUPABASE_SERVICE_ROLE_KEY = previous.serviceRoleKey;
    }
  }
});

test("San Francisco service client requires its own Supabase config", () => {
  const previous = {
    url: process.env.NEXT_PUBLIC_SAN_FRANCISCO_SUPABASE_URL,
    anonKey: process.env.NEXT_PUBLIC_SAN_FRANCISCO_SUPABASE_ANON_KEY,
    serviceRoleKey: process.env.SAN_FRANCISCO_SUPABASE_SERVICE_ROLE_KEY
  };

  delete process.env.NEXT_PUBLIC_SAN_FRANCISCO_SUPABASE_URL;
  delete process.env.NEXT_PUBLIC_SAN_FRANCISCO_SUPABASE_ANON_KEY;
  delete process.env.SAN_FRANCISCO_SUPABASE_SERVICE_ROLE_KEY;

  try {
    assert.throws(
      () => getServiceSupabaseClientForJurisdiction("san-francisco"),
      (error) =>
        error instanceof Error &&
        error.message === SAN_FRANCISCO_MISSING_SUPABASE_CONFIG_MESSAGE
    );
  } finally {
    if (previous.url === undefined) {
      delete process.env.NEXT_PUBLIC_SAN_FRANCISCO_SUPABASE_URL;
    } else {
      process.env.NEXT_PUBLIC_SAN_FRANCISCO_SUPABASE_URL = previous.url;
    }

    if (previous.anonKey === undefined) {
      delete process.env.NEXT_PUBLIC_SAN_FRANCISCO_SUPABASE_ANON_KEY;
    } else {
      process.env.NEXT_PUBLIC_SAN_FRANCISCO_SUPABASE_ANON_KEY = previous.anonKey;
    }

    if (previous.serviceRoleKey === undefined) {
      delete process.env.SAN_FRANCISCO_SUPABASE_SERVICE_ROLE_KEY;
    } else {
      process.env.SAN_FRANCISCO_SUPABASE_SERVICE_ROLE_KEY = previous.serviceRoleKey;
    }
  }
});
