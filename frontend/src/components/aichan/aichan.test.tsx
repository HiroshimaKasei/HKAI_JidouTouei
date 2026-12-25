import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { ACTIONS } from "./actions";
import { AiChan } from "./AiChan";
import { EVENTS, eventOn, fitsDay, pickAction, pickOutfit, seasonOf } from "./calendar";
import { OUTFITS } from "./outfits";

const day = (text: string, year = 2026) => new Date(`${year}-${text}T12:00:00`);

describe("AI-chan's outfits, animations and days", () => {
  it("has 60 outfits, 60 animations and a meal, with names in both languages", () => {
    for (const [list, count] of [[OUTFITS, 60], [ACTIONS, 61]] as const) {
      expect(new Set(list.map((item) => item.id)).size).toBe(count);
      expect(list.filter((item) => !item.name.ja || !item.name.en)).toEqual([]);
    }
  });

  it("has an outfit and an animation for every special day", () => {
    for (const event of EVENTS) {
      expect(OUTFITS.some((outfit) => outfit.event === event.id), event.id).toBe(true);
      expect(ACTIONS.some((action) => action.event === event.id), event.id).toBe(true);
    }
  });

  it("dresses for the day and the season", () => {
    expect(eventOn(day("12-25"))?.id).toBe("christmas");
    expect(eventOn(day("12-26"))).toBeNull();
    expect(eventOn(day("01-01", 2027))?.id).toBe("newyear");
    expect(["01-10", "04-20", "07-10", "10-10"].map((text) => seasonOf(day(text)))).toEqual(["winter", "spring", "summer", "autumn"]);
    for (let i = 0; i < 20; i++) {
      expect(pickOutfit(OUTFITS, day("12-24"), () => i / 20).event).toBe("christmas");
      expect(fitsDay(pickOutfit(OUTFITS, day("05-20"), () => i / 20), day("05-20"))).toBe(true);
      expect(pickAction(ACTIONS, day("05-20"), () => i / 20).event).toBeUndefined();
    }
  });

  it("never eats by chance, and puts away what she holds while she eats", () => {
    for (let i = 0; i < 200; i++) expect(pickAction(ACTIONS, day("05-20"), () => i / 200).id).not.toBe("okonomiyaki");
    const meal = ACTIONS.find((action) => action.id === "okonomiyaki")!;
    const holding = OUTFITS.find((outfit) => outfit.hold)!;
    const { container, rerender } = render(<AiChan outfit={holding} action={meal} />);
    expect(container.querySelectorAll(".aichan-food")).toHaveLength(1);
    expect(container.querySelectorAll(".aichan-armR")).toHaveLength(1);
    rerender(<AiChan outfit={holding} mood="wait" action={meal} />); // SAM works
    expect(container.querySelector(".aichan-food")).toBeNull();
    expect(container.querySelectorAll(".aichan-armR")).toHaveLength(2);
  });

  it("can be drawn in every outfit and every animation", () => {
    for (const outfit of OUTFITS) expect(() => render(<AiChan outfit={outfit} />).unmount(), outfit.id).not.toThrow();
    for (const action of ACTIONS) expect(() => render(<AiChan action={action} />).unmount(), action.id).not.toThrow();
  });
});
