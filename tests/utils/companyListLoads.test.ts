import { describe, expect, test } from "vitest";
import { companyListLoads } from "~/utils/companyListLoads";

type Kind = "navigate" | "refresh";

function setup() {
  const loads = companyListLoads();
  const shown: string[] = [];
  const start = (kind: Kind, name: string) => {
    let answer!: () => void;
    let fail!: () => void;
    const load = new Promise<string>((resolve, reject) => {
      answer = () => resolve(name);
      fail = () => reject(new Error(name));
    });
    const done = loads[kind](
      () => load,
      (list) => shown.push(list),
    );
    return {
      answer: () => {
        answer();
        return done;
      },
      fail: () => {
        fail();
        return done;
      },
    };
  };
  return { shown, start };
}

describe("companyListLoads", () => {
  test.each<Kind>(["navigate", "refresh"])("a lone %s shows its list", async (kind) => {
    const { shown, start } = setup();
    expect(await start(kind, "A").answer()).toBe(true);
    expect(shown).toEqual(["A"]);
  });

  test.each<Kind>(["navigate", "refresh"])("a %s that fails shows nothing", async (kind) => {
    const { shown, start } = setup();
    await expect(start(kind, "A").fail()).rejects.toThrow("A");
    expect(shown).toEqual([]);
  });

  test("Home answering after a company opened later is dropped", async () => {
    const { shown, start } = setup();
    const home = start("navigate", "Home");
    const company = start("navigate", "A");

    expect(await company.answer()).toBe(true);
    expect(await home.answer()).toBe(false);
    expect(shown).toEqual(["A"]);
  });

  test("an earlier navigation is dropped even when it answers first", async () => {
    const { shown, start } = setup();
    const parent = start("navigate", "Parent");
    const child = start("navigate", "Child");

    expect(await parent.answer()).toBe(false);
    expect(await child.answer()).toBe(true);
    expect(shown).toEqual(["Child"]);
  });

  test("a refresh answering after a navigation is shown is dropped, and so is its failure", async () => {
    const { shown, start } = setup();
    const late = start("refresh", "A again");
    await start("navigate", "B").answer();
    expect(await late.answer()).toBe(false);

    const failing = start("refresh", "B again");
    await start("navigate", "C").answer();
    expect(await failing.fail()).toBe(false);
    expect(shown).toEqual(["B", "C"]);
  });

  test("a refresh does not cancel a navigation still loading", async () => {
    const { shown, start } = setup();
    const navigation = start("navigate", "B");
    expect(await start("refresh", "A again").answer()).toBe(true);
    expect(await navigation.answer()).toBe(true);
    expect(shown).toEqual(["A again", "B"]);
  });

  test("a refresh is still shown when the navigation after it fails", async () => {
    const { shown, start } = setup();
    const refresh = start("refresh", "A again");
    await expect(start("navigate", "B").fail()).rejects.toThrow("B");
    expect(await refresh.answer()).toBe(true);
    expect(shown).toEqual(["A again"]);
  });

  test("of two refreshes only the later one is shown", async () => {
    const { shown, start } = setup();
    const first = start("refresh", "old");
    const second = start("refresh", "new");
    expect(await second.answer()).toBe(true);
    expect(await first.answer()).toBe(false);
    expect(shown).toEqual(["new"]);
  });
});
