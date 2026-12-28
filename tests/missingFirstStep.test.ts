import assert from "node:assert/strict";
import test from "node:test";
import { missingFirstStepIssue } from "@/lib/llm/summaryClaims";

const LANDMARK = "Initiating Landmark Designation - Valencia Rose";

test("rejects a summary that turns the start of a process into its final decision", () => {
  // Published for 29 San Francisco buildings on December 15, 2026.
  assert.match(
    missingFirstStepIssue(LANDMARK, "The Board adopted a resolution to designate Valencia Rose as a historic landmark.") || "",
    /only initiates/
  );
  assert.ok(missingFirstStepIssue(
    "Resolution initiating landmark designation under Article 10 of the Planning Code for Valencia Rose",
    "The Board will vote on designating Valencia Rose as a landmark."
  ));
  assert.ok(missingFirstStepIssue(
    "Initiation of general vacation proceeding of a portion of Spring Street",
    "The council will consider adopting a resolution to vacate a portion of Spring Street."
  ));
});

test("accepts summaries that keep the first step", () => {
  for (const summary of [
    "The Board adopted a resolution to initiate landmark designation for Valencia Rose.",
    "The Board started the landmark process for Valencia Rose.",
    "This is the first step toward making Valencia Rose a landmark."
  ]) assert.equal(missingFirstStepIssue(LANDMARK, summary), null);
});

test("ignores titles whose own action is something else", () => {
  for (const title of [
    "Closed session regarding litigation that has been initiated formally pursuant to Government Code Section 54956.9(d)(1)",
    "Ordinance amending the Planning Code to designate the Transamerica Pyramid as a landmark",
    "Discussion of the Clean Streets Initiative",
    ""
  ]) assert.equal(missingFirstStepIssue(title, "The Council will discuss the case."), null);
});
