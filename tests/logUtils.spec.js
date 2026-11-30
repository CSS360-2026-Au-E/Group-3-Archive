const { expect } = require("chai");
const { dateStamp, timeStamp, parseDate, getDateRange } = require("../src/logsys/logUtils");

describe("UTC date utilities", function () {
  it("uses the UTC date for dateStamp", function () {
    const date = new Date("2026-11-29T07:30:00Z");
    expect(dateStamp(date)).to.equal("2026-11-29");
  });

  it("uses the UTC time for timeStamp", function () {
    const date = new Date("2026-11-29T07:30:00Z");
    expect(timeStamp(date)).to.equal("07:30:00");
  });

  it("parses today as the UTC date", function () {
    const today = new Date();
    expect(parseDate("today")).to.equal(dateStamp(today));
  });

  it("parses yesterday as the previous UTC date", function () {
    const today = new Date();
    const yesterday = new Date(today);
    yesterday.setUTCDate(yesterday.getUTCDate() - 1);
    expect(parseDate("yesterday")).to.equal(dateStamp(yesterday));
  });

  it("generates a date range using UTC dates", function () {
    const range = getDateRange("2026-11-28", "2026-11-29");
    expect(range).to.deep.equal(["2026-11-28", "2026-11-29"]);
  });
});