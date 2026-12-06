"use strict";

/**
 * public/assets/stats.js：学生索引 / 等级分（Elo）/ 排序 / 均值中位数。
 *
 * 只读 stats.js 源码，在 node:vm 沙箱里加载；数据全部在测试里构造，不读写 data/。
 */

const test = require("node:test");
const assert = require("node:assert/strict");

const {
  loadStatsModule,
  makeWorld,
  makeSub,
  makeAssignment,
  roster,
  names,
  plain
} = require("./stats-harness");

function ratingOf(world, name, cls) {
  const map = world.api.studentIndex();
  return map[name + "|" + (cls || "未分班")];
}

/* ---------------- 模块形态 ---------------- */

test("stats.js：通过 window.DESK_MOD.stats.init 暴露纯函数，且不覆盖其他模块", () => {
  const win = loadStatsModule({ DESK_MOD: { views: { alive: true } } });
  assert.equal(typeof win.DESK_MOD.stats.init, "function");
  assert.deepEqual(plain(win.DESK_MOD.views), { alive: true });

  const { api } = makeWorld();
  ["studentIndex", "meanOf", "medianOf", "assignmentDifficulty", "rankedByAvg",
    "rankedList", "avgScores", "sortByMode", "classDimAvgs", "issueStats"].forEach((fn) => {
    assert.equal(typeof api[fn], "function", "缺少导出：" + fn);
  });
});

/* ---------------- meanOf / medianOf ---------------- */

test("meanOf：空数组为 0，其余为算术平均", () => {
  const { api } = makeWorld();
  assert.equal(api.meanOf([]), 0);
  assert.equal(api.meanOf([2]), 2);
  assert.equal(api.meanOf([1, 2, 3, 4]), 2.5);
  assert.equal(api.meanOf([0.5, 1.5]), 1);
  assert.equal(api.meanOf([13, 5, 9]), 9);
});

test("medianOf：空为 0，奇数取中位、偶数取中间两数均值，且不修改入参", () => {
  const { api } = makeWorld();
  assert.equal(api.medianOf([]), 0);
  assert.equal(api.medianOf([5]), 5);
  assert.equal(api.medianOf([3, 1, 2]), 2);
  assert.equal(api.medianOf([4, 1, 3, 2]), 2.5);
  assert.equal(api.medianOf([-3, -1, -2]), -2);

  const src = [3, 1, 2];
  api.medianOf(src);
  assert.deepEqual(src, [3, 1, 2]);
});

/* ---------------- studentIndex：基准与空数据 ---------------- */

test("studentIndex：没有名单和作业时返回空索引", () => {
  const { api } = makeWorld();
  assert.deepEqual(plain(api.studentIndex()), {});
});

test("studentIndex：只有名单时基准分 1000、未参赛，班级缺省为未分班", () => {
  const w = makeWorld({ roster: [roster("甲", "一班"), roster("乙", "二班"), { name: "丙" }] });
  const map = w.api.studentIndex();
  assert.deepEqual(Object.keys(map).sort(), ["丙|未分班", "乙|二班", "甲|一班"]);

  const jia = map["甲|一班"];
  assert.equal(jia.key, "甲|一班");
  assert.equal(jia.name, "甲");
  assert.equal(jia.cls, "一班");
  assert.equal(jia.rating, 1000);
  assert.equal(jia.games, 0);
  assert.equal(jia.avg, null);
  assert.equal(jia.best, null);
  assert.equal(jia.count, 0);
  assert.deepEqual(plain(jia.subs), []);
  assert.deepEqual(plain(jia.ratingHistory), []);

  assert.equal(map["丙|未分班"].cls, "未分班");
});

test("studentIndex：提交里出现但名单里没有的学生也会建索引", () => {
  const w = makeWorld({
    assignments: [makeAssignment("a1", { cls: "三班", submissions: [makeSub("插班生", 12)] })]
  });
  const map = w.api.studentIndex();
  assert.equal(map["插班生|三班"].cls, "三班");
  assert.equal(map["插班生|三班"].count, 1);
});

/* ---------------- Elo ---------------- */

test("Elo：首次比较 K=32，胜者 +16、负者 −16（对称、零和）", () => {
  const w = makeWorld({
    roster: [roster("甲", "一班"), roster("乙", "一班")],
    assignments: [makeAssignment("a1", { title: "第一次写作", submissions: [makeSub("甲", 15), makeSub("乙", 10)] })]
  });
  const map = w.api.studentIndex();

  assert.equal(map["甲|一班"].rating, 1016);
  assert.equal(map["乙|一班"].rating, 984);
  assert.equal(map["甲|一班"].games, 1);
  assert.equal(map["乙|一班"].games, 1);
  assert.equal(map["甲|一班"].rating + map["乙|一班"].rating, 2000);

  assert.deepEqual(plain(map["甲|一班"].ratingHistory), [
    { aid: "a1", title: "第一次写作", rating: 1016, score: 15 }
  ]);
  assert.deepEqual(plain(map["乙|一班"].ratingHistory), [
    { aid: "a1", title: "第一次写作", rating: 984, score: 10 }
  ]);
});

test("Elo：平局分数不变，但计为一次已参与作业并写入走势", () => {
  const w = makeWorld({
    assignments: [makeAssignment("a1", { submissions: [makeSub("甲", 12), makeSub("乙", 12)] })]
  });
  const map = w.api.studentIndex();
  assert.equal(map["甲|未分班"].rating, 1000);
  assert.equal(map["乙|未分班"].rating, 1000);
  assert.equal(map["甲|未分班"].games, 1);
  assert.equal(map["甲|未分班"].ratingHistory.length, 1);
  assert.equal(map["甲|未分班"].ratingHistory[0].score, 12);
});

test("Elo：一道题只更新一次，结果与提交顺序无关", () => {
  const subs = [makeSub("甲", 15), makeSub("乙", 12), makeSub("丙", 9)];
  const permutations = [
    [0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]
  ];
  const first = {};

  permutations.forEach((order, idx) => {
    const w = makeWorld({
      assignments: [makeAssignment("a1", { submissions: order.map((i) => subs[i]) })]
    });
    const map = w.api.studentIndex();
    const got = [map["甲|未分班"].rating, map["乙|未分班"].rating, map["丙|未分班"].rating];
    if (idx === 0) {
      first.ratings = got;
      // 三人同分基准：期望各 1 胜场，实际 2/1/0 → 每人 ±16。
      assert.deepEqual(got, [1016, 1000, 984]);
    } else {
      assert.deepEqual(got, first.ratings, "提交顺序不应影响等级分：" + order.join(","));
    }
    assert.equal(map["甲|未分班"].games, 1);
  });
});

test("Elo：同一学生同一作业的重复提交只算一次，但平均分统计全部", () => {
  const w = makeWorld({
    assignments: [makeAssignment("a1", {
      submissions: [makeSub("甲", 10), makeSub("甲", 16, { submitted: "2026-01-02" }), makeSub("乙", 5)]
    })]
  });
  const map = w.api.studentIndex();
  const jia = map["甲|未分班"];

  assert.equal(jia.games, 1);
  assert.equal(jia.rating, 1016, "重复提交不应把一次对局算两遍");
  assert.equal(jia.count, 2);
  assert.equal(jia.avg, 13);
  assert.equal(jia.best, 16);
  assert.equal(jia.ratingHistory.length, 1);
  assert.equal(jia.ratingHistory[0].score, 10, "同一作业只用第一条完成提交参与比较");
});

test("Elo：K 随已参与作业数衰减 32 → 24 → 16", () => {
  // 每轮先平局把 games 抬高（平局 delta 为 0，分数保持 1000），最后一场再分胜负。
  function build(rounds) {
    const list = [];
    for (let i = 0; i < rounds; i++) {
      list.push(makeAssignment("t" + i, { submissions: [makeSub("甲", 12), makeSub("乙", 12)] }));
    }
    list.push(makeAssignment("final", { submissions: [makeSub("甲", 15), makeSub("乙", 10)] }));
    return makeWorld({ assignments: list });
  }

  const fresh = build(0).api.studentIndex();
  assert.equal(fresh["甲|未分班"].rating, 1016, "games=0 时 K=32 → +16");
  assert.equal(fresh["甲|未分班"].games, 1);

  const five = build(5).api.studentIndex();
  assert.equal(five["甲|未分班"].games, 6);
  assert.equal(five["甲|未分班"].rating, 1012, "games=5 时 K=24 → +12");
  assert.equal(five["乙|未分班"].rating, 988);

  const fifteen = build(15).api.studentIndex();
  assert.equal(fifteen["甲|未分班"].games, 16);
  assert.equal(fifteen["甲|未分班"].rating, 1008, "games=15 时 K=16 → +8");
  assert.equal(fifteen["乙|未分班"].rating, 992);
});

test("Elo：单独一人的作业不更新等级分，但仍写进走势", () => {
  const w = makeWorld({
    assignments: [makeAssignment("a1", { submissions: [makeSub("甲", 12)] })]
  });
  const jia = w.api.studentIndex()["甲|未分班"];
  assert.equal(jia.rating, 1000);
  assert.equal(jia.games, 0, "没有对手就没有对局");
  assert.equal(jia.ratingHistory.length, 1);
  assert.equal(jia.ratingHistory[0].rating, 1000);
});

test("studentIndex：匿名与未完成提交不进入等级分和平均分", () => {
  const w = makeWorld({
    assignments: [makeAssignment("a1", {
      cls: "一班",
      submissions: [
        makeSub("甲", 15),
        makeSub("乙", 10),
        makeSub("匿名", 20, { anon: true }),
        makeSub("丙", 20, { status: "pending" })
      ]
    })]
  });
  const map = w.api.studentIndex();

  assert.equal(map["匿名|一班"], undefined, "匿名提交不建索引");
  assert.equal(map["甲|一班"].rating, 1016, "匿名的高分不参与比较");
  assert.equal(map["乙|一班"].rating, 984);
  assert.equal(map["丙|一班"].rating, 1000);
  assert.equal(map["丙|一班"].games, 0, "未完成提交不参赛");
  assert.equal(map["丙|一班"].avg, null);
  assert.equal(map["丙|一班"].count, 0);
});

test("studentIndex：scope 只在该班内比较，别班学生保持基准", () => {
  const w = makeWorld({
    roster: [roster("甲", "一班"), roster("乙", "一班"), roster("丙", "二班")],
    assignments: [makeAssignment("a1", { submissions: [makeSub("甲", 15), makeSub("乙", 10), makeSub("丙", 5)] })]
  });

  const scoped = w.api.studentIndex("一班");
  assert.equal(scoped["甲|一班"].rating, 1016);
  assert.equal(scoped["乙|一班"].rating, 984);
  assert.equal(scoped["丙|二班"].rating, 1000);
  assert.equal(scoped["丙|二班"].games, 0, "班内口径不拿别班当对手");

  const other = w.api.studentIndex("二班");
  assert.equal(other["丙|二班"].rating, 1000, "二班只有一人，无法比较");
  assert.equal(other["丙|二班"].games, 0);

  const mixed = w.api.studentIndex();
  assert.equal(mixed["甲|一班"].rating, 1016);
  assert.equal(mixed["乙|一班"].rating, 1000);
  assert.equal(mixed["丙|二班"].rating, 984, "全年级口径下跨班比较");
});

test("studentIndex：subs 按提交时间升序，avg/best/count 覆盖全部已完成提交", () => {
  const w = makeWorld({
    assignments: [
      makeAssignment("a1", { submissions: [makeSub("甲", 16, { submitted: "2026-02-01" }), makeSub("乙", 10)] }),
      makeAssignment("a2", { submissions: [makeSub("甲", 10, { submitted: "2026-01-01" }), makeSub("乙", 16)] })
    ]
  });
  const jia = w.api.studentIndex()["甲|未分班"];

  assert.deepEqual(plain(jia.subs.map((x) => ({ aid: x.a.id, score: x.score }))), [
    { aid: "a2", score: 10 },
    { aid: "a1", score: 16 }
  ]);
  assert.equal(jia.avg, 13);
  assert.equal(jia.best, 16);
  assert.equal(jia.count, 2);
  assert.equal(jia.games, 2);

  const map = w.api.studentIndex();
  assert.equal(map["甲|未分班"].rating, 999);
  assert.equal(map["乙|未分班"].rating, 1001);
});

/* ---------------- rankedByAvg ---------------- */

test("rankedByAvg：平均分降序、未提交排最后，可按班级过滤", () => {
  const w = makeWorld({
    roster: [roster("甲", "一班"), roster("乙", "一班"), roster("丙", "二班"), roster("丁", "一班")],
    assignments: [
      makeAssignment("a1", { submissions: [makeSub("甲", 16), makeSub("乙", 14), makeSub("丙", 12)] }),
      makeAssignment("a2", { submissions: [makeSub("乙", 16), makeSub("丙", 16)] })
    ]
  });

  const all = plain(w.api.rankedByAvg().map((s) => s.name));
  assert.deepEqual(all, ["甲", "乙", "丙", "丁"]);

  const one = plain(w.api.rankedByAvg("一班").map((s) => s.name));
  assert.deepEqual(one, ["甲", "乙", "丁"]);

  const last = w.api.rankedByAvg()[3];
  assert.equal(last.name, "丁");
  assert.equal(last.avg, null);
});

test("rankedByAvg：平均分相同按提交数降序", () => {
  const w = makeWorld({
    assignments: [
      makeAssignment("a1", { submissions: [makeSub("甲", 15), makeSub("乙", 15)] }),
      makeAssignment("a2", { submissions: [makeSub("乙", 15)] })
    ]
  });
  const list = w.api.rankedByAvg();
  assert.equal(list[0].name, "乙");
  assert.equal(list[0].count, 2);
  assert.equal(list[1].name, "甲");
  assert.equal(list[1].count, 1);
  assert.equal(list[0].avg, list[1].avg);
});

/* ---------------- sortByMode ---------------- */

function sampleStudents() {
  return [
    { name: "甲", avg: 12, best: 15, count: 2, rating: 1000, games: 1 },
    { name: "乙", avg: null, best: null, count: 0, rating: 1000, games: 0 },
    { name: "丙", avg: 14, best: 20, count: 1, rating: 980, games: 1 },
    { name: "丁", avg: 12, best: 10, count: 3, rating: 1020, games: 0 }
  ];
}

test("sortByMode：avg / best / count / 缺省（等级分）四种模式", () => {
  const { api } = makeWorld();
  const base = sampleStudents();
  const byNames = (mode) => api.sortByMode(base, mode).map((s) => s.name);

  assert.deepEqual(byNames("avg"), ["丙", "丁", "甲", "乙"], "平均分降序，同分按提交数，null 排最后");
  assert.deepEqual(byNames("best"), ["丙", "甲", "丁", "乙"], "最高分降序，null 排最后");
  assert.deepEqual(byNames("count"), ["丁", "甲", "丙", "乙"], "提交数降序");
  assert.deepEqual(byNames("rating"), ["甲", "丙", "丁", "乙"], "缺省按等级分：有对局的先排，再按分数降序");
});

test("sortByMode：非法 / 缺失模式回落到等级分排序", () => {
  const { api } = makeWorld();
  const base = sampleStudents();
  const expected = ["甲", "丙", "丁", "乙"];

  ["elo", "bogus", "", undefined, null].forEach((mode) => {
    assert.deepEqual(api.sortByMode(base, mode).map((s) => s.name), expected, "mode=" + String(mode));
  });
});

test("sortByMode：best 缺失（undefined）与 null 一样排最后，且不修改入参", () => {
  const { api } = makeWorld();
  const base = [
    { name: "甲", avg: 10, best: undefined, count: 1, rating: 1000, games: 1 },
    { name: "乙", avg: 9, best: 12, count: 1, rating: 1000, games: 1 },
    { name: "丙", avg: 8, best: null, count: 1, rating: 1000, games: 1 }
  ];
  const order = api.sortByMode(base, "best").map((s) => s.name);
  assert.deepEqual(order, ["乙", "甲", "丙"]);

  api.sortByMode(base, "avg");
  assert.deepEqual(base.map((s) => s.name), ["甲", "乙", "丙"], "排序应在副本上进行");
});

/* ---------------- avgScores / rankedList ---------------- */

test("avgScores：空列表返回 null，其余取分数均值", () => {
  const { api } = makeWorld();
  assert.equal(api.avgScores([]), null);
  assert.equal(api.avgScores([{ score: 10 }, { score: 16 }]), 13);
  assert.equal(api.avgScores([{ score: 18 }]), 18);
});

test("rankedList：有对局的排在前面，按等级分降序，可过滤班级", () => {
  const w = makeWorld({
    roster: [roster("甲", "一班"), roster("乙", "一班"), roster("丙", "二班"), roster("丁", "一班")],
    assignments: [makeAssignment("a1", {
      submissions: [makeSub("甲", 16), makeSub("乙", 12), makeSub("丙", 12)]
    })]
  });

  const all = w.api.rankedList();
  assert.equal(all[0].name, "甲");
  assert.equal(all[0].rating, 1016);
  assert.equal(all[all.length - 1].name, "丁", "没有对局的排最后");
  assert.equal(all[all.length - 1].games, 0);

  const oneClass = plain(w.api.rankedList("一班").map((s) => s.name));
  assert.deepEqual(oneClass, ["甲", "乙", "丁"]);
});
