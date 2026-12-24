import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

test("a forced light text color has an equally forced dark one", () => {
  const files = ["app", "components"].flatMap((directory) =>
    fs.readdirSync(directory, { recursive: true, encoding: "utf8" })
      .filter((file) => file.endsWith(".tsx"))
      .map((file) => path.join(directory, file))
  );
  // "!text-x dark:text-y" compiles to an !important light color that always beats
  // the dark one, leaving dark text on the dark background.
  const broken = files.flatMap((file) =>
    [...fs.readFileSync(file, "utf8").matchAll(/(?:^|[\s"'`])!text-\[[^\]]+\][^"'`]*\sdark:text-/g)].map(() => file)
  );
  assert.deepEqual(broken, []);
});
