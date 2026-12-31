import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, test } from "vitest";

const ROOT = join(__dirname, "../../..");
const SCANNED = ["server/api", "server/utils"];

const COMPANY_INHERITANCE = "company inheritance is lmco/tir#224";
const READS_THAT_STAY: Record<string, string> = {
  "server/api/boundaries/users/add.post.ts": "adds a member, so it writes the member table",
  "server/api/boundaries/users/edit.put.ts":
    "changes a stored role and applies the Owner rules to stored rows",
  "server/api/boundaries/users/remove.post.ts":
    "removes a stored membership, an inherited role is changed at the company",
  "server/api/boundaries/create.post.ts": "makes the creator the first Owner",
  "server/api/boundaries/list.post.ts":
    "reads only the Owner, for the Owner column and the Owner-only Delete menu, and no Owner is inherited",
  "server/api/tiers/users/add.post.ts": "adds a company member",
  "server/api/tiers/users/edit.put.ts": "changes a stored company role and applies the Owner rules",
  "server/api/tiers/users/remove.post.ts": "removes a stored company membership",
  "server/api/tiers/create.post.ts": "makes the creator the first company Owner",
  "server/api/tiers/list.post.ts": `reads the company Owner for the Owner column and the Delete menu, and ${COMPANY_INHERITANCE}`,
  "server/api/tiers/users/list.get.ts": `lists company members, ${COMPANY_INHERITANCE}`,
  "server/api/favorites/list.get.ts": `lists favourite companies by company membership, ${COMPANY_INHERITANCE}`,
  "server/utils/userFavorites.ts": `favouriting a company needs a company membership, ${COMPANY_INHERITANCE}`,
  "server/utils/permissionCheck.ts": `gives userCheck the company role, ${COMPANY_INHERITANCE}`,
  "server/api/vuln/lock.put.ts":
    "loads members for a console.log and decides nothing, its access check is lmco/tir#51",
  "server/api/vuln/override.post.ts":
    "loads members for a console.log and decides nothing, its access check is lmco/tir#51",
  "server/api/override/override.post.ts":
    "loads members for a console.log and decides nothing, lmco/tir#51 and lmco/tir#123",
};

interface MemberTableRead {
  line: number;
  rule: string;
}

const NAMES_A_MEMBER_TABLE =
  /\b(?:get|add|remove|set|has|count|create)?(?:Boundary|Tier)_Users?\b(?!\??\s*:)|["'`](?:Boundary|Tier)_Users["'`]|\.(?:Boundary|Tier)_Users\b/g;
const MEMBER_ASSOCIATION_MIXIN =
  /\b\w*(?:boundary|tier)\w*\??\.(?:get|add|remove|set|has|count)Users?\(/gi;
const MEMBERSHIP_ASSOCIATION_MIXIN =
  /\b\w*(?:user|member|account)\w*\??\.(?:get|add|remove|set|has|count|create)(?:Boundar(?:y|ies)|Tiers?)\(/gi;
const QUERY_CALL =
  /\b(Boundary|Tier|User)\.(?:findAll|findOne|findByPk|findAndCountAll|findOrCreate|count)\s*\(/g;
const INCLUDES_USERS = /model:\s*User\b/g;
const INCLUDES_UNALIASED_BOUNDARIES = /model:\s*(?:Boundary|Tier)\b(?![^{}]*\bas\s*:)/g;
const INCLUDE_TARGETS = /\binclude:\s*(\[[^\]]*\]|\w+)/g;

function bareIncludes(args: string, offset: number, source: string, names: string[], rule: string) {
  return [...args.matchAll(INCLUDE_TARGETS)].flatMap((include) => {
    const targets = include[1].startsWith("[")
      ? include[1]
          .slice(1, -1)
          .split(",")
          .map((target) => target.trim())
      : [include[1]];
    return targets.some((target) => names.includes(target))
      ? [{ line: lineAt(source, offset + include.index!), rule }]
      : [];
  });
}

function argumentsOf(source: string, openParen: number) {
  let depth = 0;
  let quote: string | null = null;
  for (let i = openParen; i < source.length; i++) {
    const char = source[i];
    if (quote) {
      if (char === "\\") i++;
      else if (char === quote) quote = null;
      continue;
    }
    if (char === '"' || char === "'" || char === "`") quote = char;
    else if (char === "(") depth++;
    else if (char === ")" && --depth === 0) return source.slice(openParen, i + 1);
  }
  return source.slice(openParen);
}

const lineAt = (source: string, offset: number) => source.slice(0, offset).split("\n").length;

function matches(pattern: RegExp, text: string, offset: number, source: string, rule: string) {
  return [...text.matchAll(pattern)].map((match) => ({
    line: lineAt(source, offset + match.index!),
    rule,
  }));
}

function memberTableReads(source: string): MemberTableRead[] {
  const reads = [
    ...matches(NAMES_A_MEMBER_TABLE, source, 0, source, "names a member table"),
    ...matches(MEMBER_ASSOCIATION_MIXIN, source, 0, source, "uses a member association"),
    ...matches(MEMBERSHIP_ASSOCIATION_MIXIN, source, 0, source, "uses a membership association"),
  ];
  for (const call of source.matchAll(QUERY_CALL)) {
    const openParen = call.index! + call[0].length - 1;
    const args = argumentsOf(source, openParen);
    reads.push(
      ...matches(INCLUDES_USERS, args, openParen, source, "includes the members of a boundary"),
    );
    if (call[1] !== "User") {
      reads.push(
        ...bareIncludes(args, openParen, source, ["User"], "includes the members of a boundary"),
      );
      continue;
    }
    reads.push(
      ...bareIncludes(
        args,
        openParen,
        source,
        ["Boundary", "Tier"],
        "includes the boundaries of a member",
      ),
    );
    reads.push(
      ...matches(
        INCLUDES_UNALIASED_BOUNDARIES,
        args,
        openParen,
        source,
        "includes the boundaries of a member",
      ),
    );
  }
  return reads.sort((a, b) => a.line - b.line);
}

function sourceFiles(dir: string): string[] {
  return readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return entry.name.endsWith(".ts") ? [path] : [];
  });
}

function readsInScannedFiles() {
  return SCANNED.flatMap(sourceFiles).flatMap((path) =>
    memberTableReads(readFileSync(join(ROOT, path), "utf8")).map((read) => ({
      file: relative(ROOT, join(ROOT, path)),
      ...read,
    })),
  );
}

describe("member table reads under server/api and server/utils", () => {
  const reads = readsInScannedFiles();

  test("go through the effective role module unless they are on the list of reads that stay", () => {
    const unlisted = reads
      .filter((read) => !(read.file in READS_THAT_STAY))
      .map((read) => `${read.file}:${read.line} ${read.rule}`);

    expect(unlisted).toEqual([]);
  });

  test("the list of reads that stay names only files that still read a member table", () => {
    const filesWithReads = new Set(reads.map((read) => read.file));

    expect(Object.keys(READS_THAT_STAY).filter((file) => !filesWithReads.has(file))).toEqual([]);
  });
});

describe("a member table read", () => {
  test.each([
    ["a member model by name", "await Boundary_User.findAll({ where: { UserId } });"],
    ["the table in raw SQL", 'await sequelize.query(`SELECT * FROM "Tier_Users"`);'],
    [
      "the users of a boundary",
      "Boundary.findOne({ where: { id }, include: [{ model: User, where: { id: userId } }] });",
    ],
    ["the boundaries of a user", "User.findAll({ include: [{ model: Boundary }] });"],
    [
      "the members of a favourite",
      'User.findByPk(id, { include: [{ model: Tier, as: "FavoriteTiers", include: [{ model: User }] }] });',
    ],
    ["a member association", "await boundary.addUser(user, { through: { BoundaryRoleId: 1 } });"],
    ["the rows of a member include", "boundary.dataValues.Boundary_Users.find(isCaller);"],
    ["a bare member model in an include", "Boundary.findByPk(id, { include: [User] });"],
    ["a bare member model as the include", "Tier.findOne({ where: { id }, include: User });"],
    ["the boundaries of a user as a bare include", "User.findAll({ include: [Role, Boundary] });"],
    ["the boundaries of a user through a getter", "await user.getBoundaries();"],
    ["the companies of a member through a getter", "await member.countTiers();"],
    ["the member rows through a getter", "await boundary.getBoundary_Users();"],
    ["the table in unquoted raw SQL", 'await sequelize.query("SELECT * FROM Boundary_Users");'],
  ])("is found when the code reads %s", (_, code) => {
    expect(memberTableReads(code)).not.toEqual([]);
  });

  test.each([
    [
      "the users of an evaluation item",
      "EvaluationItem.findAll({ include: [{ model: User, where: { id } }] });",
    ],
    [
      "the favourites of a user",
      'User.findByPk(id, { include: [{ model: Boundary, as: "FavoriteBoundaries" }] });',
    ],
    ["the boundary of a system", "System.findByPk(id, { include: [{ model: Boundary }] });"],
    ["a notification recipient", "await newNotification.addUser(recipientId);"],
    ["a response key", "return { ...boundary.toJSON(), Boundary_Users: rows };"],
    ["an optional response field", "interface Listed { Boundary_Users?: Row[] }"],
    ["the controls of a record", "Control.findAll({ include: [ControlNumber] });"],
    ["the boundary of a system as a bare include", "System.findByPk(id, { include: [Boundary] });"],
    ["the company of a boundary", "await boundary.getTier();"],
    ["the boundaries of a company", "await tier.getBoundaries();"],
    ["a favourite of a user", "await user.addFavoriteBoundary(boundary);"],
  ])("is not found when the code reads %s", (_, code) => {
    expect(memberTableReads(code)).toEqual([]);
  });
});
