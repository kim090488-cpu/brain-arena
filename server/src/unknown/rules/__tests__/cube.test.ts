import { describe, expect, it } from "vitest";
import { initialCube, rollCube, validateCube, type Cube } from "../cube";

describe("initialCube", () => {
  it("기본 매핑: top=white, bottom=purple, north=red, south=yellow, east=blue, west=green", () => {
    const c = initialCube();
    expect(c).toEqual({
      top: "white",
      bottom: "purple",
      north: "red",
      south: "yellow",
      east: "blue",
      west: "green",
    });
    expect(validateCube(c)).toBe(true);
  });
});

describe("rollCube — 1회 회전", () => {
  it("right: top=white → west가 top으로", () => {
    const c = rollCube(initialCube(), "right");
    expect(c.top).toBe("green"); // west → top
    expect(c.east).toBe("white"); // top → east
    expect(c.bottom).toBe("blue"); // east → bottom
    expect(c.west).toBe("purple"); // bottom → west
    expect(c.north).toBe("red"); // 유지
    expect(c.south).toBe("yellow"); // 유지
  });

  it("left: top=white → east가 top으로", () => {
    const c = rollCube(initialCube(), "left");
    expect(c.top).toBe("blue");
    expect(c.west).toBe("white");
    expect(c.bottom).toBe("green");
    expect(c.east).toBe("purple");
  });

  it("down: top=white → north가 top으로", () => {
    const c = rollCube(initialCube(), "down");
    expect(c.top).toBe("red");
    expect(c.south).toBe("white");
    expect(c.bottom).toBe("yellow");
    expect(c.north).toBe("purple");
  });

  it("up: top=white → south가 top으로", () => {
    const c = rollCube(initialCube(), "up");
    expect(c.top).toBe("yellow");
    expect(c.north).toBe("white");
    expect(c.bottom).toBe("red");
    expect(c.south).toBe("purple");
  });
});

describe("rollCube — 왕복 = 원복", () => {
  const tests: Array<[string, "up" | "down" | "left" | "right", "up" | "down" | "left" | "right"]> = [
    ["right→left", "right", "left"],
    ["left→right", "left", "right"],
    ["up→down", "up", "down"],
    ["down→up", "down", "up"],
  ];
  for (const [name, a, b] of tests) {
    it(`${name} 왕복 후 초기 큐브`, () => {
      const start = initialCube();
      const c = rollCube(rollCube(start, a), b);
      expect(c).toEqual(start);
    });
  }
});

describe("rollCube — 4회 같은 방향 = 원복", () => {
  it("right 4회", () => {
    let c: Cube = initialCube();
    for (let i = 0; i < 4; i++) c = rollCube(c, "right");
    expect(c).toEqual(initialCube());
  });
  it("down 4회", () => {
    let c: Cube = initialCube();
    for (let i = 0; i < 4; i++) c = rollCube(c, "down");
    expect(c).toEqual(initialCube());
  });
});

describe("validateCube — 대면쌍", () => {
  it("red/yellow, blue/green, purple/white 가 대면쌍", () => {
    let c = initialCube();
    expect(validateCube(c)).toBe(true);
    c = rollCube(c, "right");
    expect(validateCube(c)).toBe(true);
    c = rollCube(c, "down");
    expect(validateCube(c)).toBe(true);
  });
  it("대면쌍 깨진 큐브는 invalid", () => {
    const bad = {
      top: "red" as const,
      bottom: "blue" as const, // 원래 red의 짝은 yellow
      north: "green" as const,
      south: "yellow" as const,
      east: "white" as const,
      west: "purple" as const,
    };
    expect(validateCube(bad)).toBe(false);
  });
});
