/* ============================================================
   批阅台 · 演示数据
   三篇中考英语习作 + 批注 + 五维评分 + 报告素材
   ============================================================ */
window.DESK = (function () {
  "use strict";

  var RUBRIC = window.DESK_RUBRIC;
  if (!RUBRIC) throw new Error("缺少评分维度配置：请确认 index.html 在 data.js 之前加载 rubric.js");

  /* 维度与满分只来自 rubric.js；这里复制成演示数据沿用的对象形状。 */
  var rubric = RUBRIC.DIMENSIONS.map(function (d) {
    return { key: d.key, label: d.label, short: d.short, max: d.max };
  });

  var bands = [
    { id: 5, name: "五档", range: "17–" + RUBRIC.TOTAL, note: "主题准确，内容全覆盖，语言基本正确；19–" + RUBRIC.TOTAL + " 分需有可见亮点。" },
    { id: 4, name: "四档", range: "13–16", note: "覆盖三方面，板块连贯；少量明显错误仍基本达意。" },
    { id: 3, name: "三档", range: "9–12", note: "覆盖两方面；语法有错但基本达意，句式简单。" },
    { id: 2, name: "二档", range: "5–8", note: "覆盖一方面；句法错误多，词汇贫乏。" },
    { id: 1, name: "一档", range: "1–4", note: "只覆盖个别要点；多为孤立词汇。" }
  ];

  var assignment = {
    id: "a-2026-spring",
    title: "The person I admire",
    cls: "九年级（3）班",
    term: "2026 春 · 期中",
    type: "英语写作",
    due: "3 月 28 日 18:00",
    requirement:
      "请以 “The person I admire” 为题写一篇短文，按下面的要点展开，词数 80 以上，超过不扣分。",
    points: [
      { t: "介绍你敬佩的人是谁", hint: "Who" },
      { t: "说明敬佩的原因，至少两点", hint: "Why" },
      { t: "谈谈他/她对你的影响", hint: "Effect" }
    ],
    rubric: rubric,
    bands: bands
  };

  var standardPrompt =
    "你是一位有二十年教龄的初中英语教师，按中考英语作文评分标准批改学生习作。\n\n" +
    "【维度与满分】" + RUBRIC.DIMENSIONS.map(function (d) { return d.label + " " + d.max; }).join("；") +
    "。五项均为整数，合计 " + RUBRIC.TOTAL + " 分。\n" +
    "【给分原则】达标给分，亮点给满。内容基本达标即可给满；逻辑、语法、词汇只“没错”不够，朴素表达各降 1 分；满分必须有可见亮点（有效衔接、非简单句、贴切搭配）。\n" +
    "【忽略标点差异】原文是学生作文照片识别出来的文字，标点符号与大小写可能缺失或错位（例如句末句号没有识别出来）。请忽略标点差异：不要因为标点问题扣分，也不要生成以标点为主题的批注、问题或改法；标点维度按“整体可读性与书写规范”给分，没有明显影响理解就给满分。\n" +
    "【整体定档】17–" + RUBRIC.TOTAL + " 五档（少量小错、有亮点）；13–16 四档；9–12 三档；5–8 二档；1–4 一档。先定档，再拆五维，五项之和必须落在档位区间。\n" +
    "【常见校准】16 分左右≈5+3+4+2+2；17 分左右≈6+3+4+2+2；18–" + RUBRIC.TOTAL + " 需要一至三项可见亮点。\n" +
    "【批注约定】加粗=亮点；删除线=必须改，后接“→ 改法”并标〔语法·时态〕〔词汇·搭配〕等；不影响理解的小问题标〔小问题·不扣分〕，不划删除线；标点类问题不标注、不扣分；只标最小错误单位。\n" +
    "【改写要求】保留学生原有身份与想法，不添加原文没有的事实，语言控制在学生可掌握的范围。";

  var submissions = [
    {
      id: "s-008",
      no: "008",
      name: "戴欣怡",
      time: "13:27",
      submitted: "2026-03-28 13:27",
      status: "done",
      scores: { content: 6, logic: 4, grammar: 4, vocab: 2, punct: 2 },
      summary:
        "三点要求全部落地，敬佩的理由落在两处可感的细节上；结尾把“给予”和“拥有”对起来，是全文最见分寸的地方。只有一处逗号粘连，属于小修。",
      lever: "先把第二段的逗号粘连改成时间状语从句，再把结尾的对照句扩开半句，18 分可以稳到 19。",
      task: [
        { state: "done", evidence: "For me, that person is my grandmother." },
        { state: "done", evidence: "种菜、分给邻居；每天读报并讲给我听。" },
        { state: "done", evidence: "She has taught me that kindness is not about how much you have, but how much you are willing to give." }
      ],
      evidence: {
        content: "三点全部覆盖，理由有两处可感细节，157 词，格式与语气都对。",
        logic: "按“是谁—为什么—影响”推进，段间有 but、Not only 等连接；层次够，过渡句还少，记 4 分。",
        grammar: "一处逗号粘连；其余准确，且有倒装与并列结构，记 4 分（满分还需更多句式变化）。",
        vocab: "用词准确但朴素，没有贴切搭配，按量表记 2 分。",
        punct: "句界、大小写、引号都清楚；句内逗号个别可再顺，不扣分。"
      },
      essay: {
        title: "The person I admire",
        paras: [
          [
            "Everyone has someone they ",
            { t: "look up to", k: "hi", ty: "词汇 · 搭配", note: "look up to 比 admire 更口语，用来引出“敬佩”很自然。", fix: "" },
            ". For me, that person is my grandmother."
          ],
          [
            "She is over seventy, but she still gets up at five every morning to take care of her small garden. She grows vegetables and ",
            { t: "gives most of them to our neighbours", k: "q", ty: "词汇 · 可升级", note: "give ... to 不算错，但 share ... with 更贴合“分给邻居”的语境。", fix: "shares most of them with our neighbours" },
            ". ",
            { t: "Once I asked her why she didn't sell them,", k: "del", ty: "语法 · 句界", note: "两个完整句被逗号连在一起。把前一句改成时间状语从句，句界就清楚了。", fix: "When I asked her why she didn't sell them," },
            " she smiled and said, “Helping others makes me happier than money.”"
          ],
          [
            "My grandmother never went to college, but she reads the newspaper every day. ",
            { t: "Not only does she know what is happening in the world, but she also explains it to me patiently.", k: "hi", ty: "语法 · 倒装", note: "倒装加并列，句式和内容一起抬起来，是全文最亮的一句。", fix: "" },
            " I still remember one evening last winter, when she told me the story of her first job. Her voice was quiet, but her eyes were bright."
          ],
          [
            "She has taught me that ",
            { t: "kindness is not about how much you have, but how much you are willing to give", k: "hi", ty: "词汇 · 表达", note: "对照结构收束全文，主题句有分量。", fix: "" },
            ". I hope I can be a person like her when I grow up."
          ]
        ]
      },
      issues: [
        {
          orig: "Once I asked her why she didn't sell them, she smiled",
          ty: "语法 · 句界",
          fix: "When I asked her why she didn't sell them, she smiled",
          why: "两个完整句用逗号连接；把前一句改成时间状语从句。"
        },
        {
          orig: "gives most of them to our neighbours",
          ty: "词汇 · 搭配",
          fix: "shares most of them with our neighbours",
          why: "不算错，但 share ... with 更贴合“分给”的语境。"
        },
        {
          orig: "I still remember one evening last winter, when she told me ...",
          ty: "标点 · 逗号",
          fix: "I still remember one evening last winter when she told me ...",
          why: "想强调“就是那个晚上”时，删掉逗号更紧；保留也不算错。"
        }
      ],
      strengths: [
        { en: "look up to", why: "比 admire 更口语，用来引出“敬佩”自然。", use: "写人物时替换 admire / respect。" },
        { en: "Not only does she know ... but she also explains ...", why: "倒装加并列，句式和内容一起抬起来。", use: "写“不仅……而且……”时用。" },
        { en: "kindness is not about how much you have, but how much you are willing to give", why: "对照结构收束全文，主题句有分量。", use: "结尾点题时用 not about A but B。" }
      ],
      upgrades: [
        { from: "gives most of them to our neighbours", to: "shares most of them with our neighbours", zh: "把大部分菜分给邻居。" },
        { from: "she reads the newspaper every day", to: "she still reads the newspaper cover to cover", zh: "她仍每天把报纸从头读到尾。" },
        { from: "Her voice was quiet, but her eyes were bright.", to: "Her voice was quiet, but her eyes lit up.", zh: "声音很轻，眼睛却亮了起来。" }
      ],
      chunks: [
        { en: "look up to sb.", zh: "敬佩某人", ex: "I look up to my grandmother for her kindness." },
        { en: "not only ... but also ...", zh: "不仅……而且……", ex: "She not only grows vegetables but also shares them with neighbours." },
        { en: "be willing to do", zh: "愿意做", ex: "She is always willing to help others." },
        { en: "teach sb. that ...", zh: "让某人明白……", ex: "She taught me that giving is a kind of happiness." }
      ],
      rewrite:
        "Everyone has someone they look up to. Mine is my grandmother, a woman of seventy who still rises at five to tend her garden. She grows vegetables and shares most of them with our neighbours. When I asked why she never sold them, she said, “Helping others makes me happier than money.” She never went to college, yet she reads the newspaper every day and explains the world to me patiently. From her I have learned that kindness is not about how much you have, but how much you are willing to give.",
      fixes: {
        now: [
          "第二段 Once I asked ... 改成 When I asked ...，把两个完整句变成主从关系。",
          "第三段补一句具体场景，让“每天读报”不只是一句概括。"
        ],
        then: [
          "结尾对照句后加半句：“That is the kind of wealth I want to have.”",
          "把 gives ... to 换成 shares ... with（见批注 ②），动词更准。"
        ]
      },
      merge: [
        { prompt: "把 “She is over seventy. She still gets up at five every morning.” 合成一句。", answer: "Although she is over seventy, she still gets up at five every morning." },
        { prompt: "用 not only ... but also ... 改写 “She reads the newspaper every day. She explains the news to me.”", answer: "She not only reads the newspaper every day but also explains the news to me." }
      ]
    },

    {
      id: "s-039",
      no: "039",
      name: "张蕴馨",
      time: "13:27",
      submitted: "2026-03-28 13:27",
      status: "done",
      scores: { content: 6, logic: 3, grammar: 4, vocab: 2, punct: 2 },
      summary:
        "结构清楚，叙事有转折，引语用得克制；两处硬伤都出在动词和关联词上，改掉就是 18 分以上的底子。",
      lever: "先改 Although ... but 和 very like，再补一句心理描写，17 分还有空间。",
      task: [
        { state: "done", evidence: "The person I admire is my English teacher, Ms. Li." },
        { state: "done", evidence: "怕开口 → 被鼓励 → 每天练习；理由落在“耐心”和“以身作则”。" },
        { state: "done", evidence: "confidence comes from practice, not from being perfect." }
      ],
      evidence: {
        content: "三点覆盖，叙事具体，116 词，格式正确。",
        logic: "时间线清楚（两年前—一天—之后—现在），但段间主要靠 After that / Now，推进偏平，记 3 分。",
        grammar: "两处错误（very like、Although ... but），其余准确，句式有变化，记 4 分。",
        vocab: "表达准确，My hands were shaking 有画面；整体仍偏朴素，记 2 分。",
        punct: "标点、引号、大小写均正确。"
      },
      essay: {
        title: "The person I admire",
        paras: [
          ["The person I admire is my English teacher, Ms. Li."],
          [
            "She is not tall, but she always stands straight in class. Two years ago, I ",
            { t: "very like", k: "del", ty: "语法 · 词性", note: "very 不能修饰动词；叙述过去，用 liked ... very much。", fix: "liked English very much" },
            " English but I never opened my mouth."
          ],
          [
            "One day, Ms. Li asked me to read a short poem ",
            { t: "in front of the class", k: "q", ty: "词汇 · 可升级", note: "补一个 aloud，才写出“读出声”的动作。", fix: "aloud in front of the class" },
            ". ",
            { t: "My hands were shaking.", k: "hi", ty: "词汇 · 细节", note: "短句写身体反应，比 “I was very nervous” 有画面。", fix: "" },
            " She walked to me and said quietly, “Take your time. I am listening.”"
          ],
          [
            "After that, I began to practise every day. ",
            { t: "Although I still make mistakes, but I am not afraid any more.", k: "del", ty: "语法 · 关联词", note: "Although 与 but 不能同时出现，删去 but。", fix: "Although I still make mistakes, I am not afraid any more." }
          ],
          [
            "Now I can talk with my classmates in English. Ms. Li taught me that ",
            { t: "confidence comes from practice, not from being perfect", k: "hi", ty: "词汇 · 表达", note: "主题句干净，而且有对照，收得住。", fix: "" },
            ". She is the person I admire most."
          ]
        ]
      },
      issues: [
        { orig: "very like", ty: "语法 · 词性", fix: "liked English very much", why: "very 不能修饰动词；叙述过去用 liked。" },
        { orig: "Although I still make mistakes, but I am not afraid any more.", ty: "语法 · 关联词", fix: "Although I still make mistakes, I am not afraid any more.", why: "Although 与 but 不能同时出现，删去 but。" },
        { orig: "She walked to me and said quietly ...", ty: "词汇 · 搭配", fix: "She walked over to me and said quietly ...", why: "walk over to 更自然，表示“走过来”。" }
      ],
      strengths: [
        { en: "My hands were shaking.", why: "短句写身体反应，比 “I was very nervous” 有画面。", use: "写紧张、害怕时，用动作代替形容词。" },
        { en: "“Take your time. I am listening.”", why: "两句口语短句，人物立刻立起来。", use: "写对话时让角色说短句。" },
        { en: "confidence comes from practice, not from being perfect", why: "主题句干净，而且有对照。", use: "结尾点题时用 come from ... not from ...。" }
      ],
      upgrades: [
        { from: "asked me to read", to: "invited me to read", zh: "请我读，语气更温和。" },
        { from: "began to practise", to: "kept practising", zh: "坚持练，比“开始练”更有分量。" },
        { from: "talk with my classmates", to: "chat with my classmates", zh: "和同学聊天，更口语。" }
      ],
      chunks: [
        { en: "be afraid of doing sth.", zh: "害怕做某事", ex: "I used to be afraid of speaking English." },
        { en: "in front of", zh: "在……面前", ex: "She asked me to read the poem in front of the class." },
        { en: "take one's time", zh: "慢慢来", ex: "Take your time; I am listening." },
        { en: "come from", zh: "来自", ex: "Confidence comes from practice." }
      ],
      rewrite:
        "The person I admire is my English teacher, Ms. Li. She is not tall, but she always stands straight in class. Two years ago, I liked English very much, yet I never opened my mouth. One day, she asked me to read a short poem aloud in front of the class. My hands were shaking. She walked over and said quietly, “Take your time. I am listening.” From that day on, I kept practising. Although I still make mistakes, I am not afraid any more. She taught me that confidence comes from practice, not from being perfect.",
      fixes: {
        now: [
          "Although ... but 删去 but，一处关联词错误直接改掉。",
          "very like 改成 liked ... very much。"
        ],
        then: [
          "把 After that 换成 From that day on，时间线更清楚。",
          "结尾主题句后补半句个人行动，比如 “so I keep a diary in English”。"
        ]
      },
      merge: [
        { prompt: "用 Although 合并 “I still make mistakes. I am not afraid any more.”", answer: "Although I still make mistakes, I am not afraid any more." },
        { prompt: "把 “She walked to me. She said quietly, 'Take your time.'” 合成一句。", answer: "She walked to me and said quietly, “Take your time.”" }
      ]
    },

    {
      id: "s-017",
      no: "017",
      name: "林一鸣",
      time: "13:29",
      submitted: "2026-03-28 13:29",
      status: "done",
      scores: { content: 5, logic: 3, grammar: 3, vocab: 1, punct: 1 },
      summary:
        "要点都在，但句子太短、重复多，读起来像一份清单；先合并短句、补连接，分数会动得最快。",
      lever: "把第二段五个短句合成两句，再补一处具体事例，内容分就能到 6。",
      task: [
        { state: "done", evidence: "The person I admire is my father." },
        { state: "partial", evidence: "只写了“帮作业、数学好、有耐心”，缺少具体事例支撑。" },
        { state: "done", evidence: "I want to be a person like him." }
      ],
      evidence: {
        content: "三点都提到，但“原因”只有一句 He is good at maths，细节不足；72 词，低于 80 词要求，记 5 分。",
        logic: "按“是谁—做什么—影响”排列，顺序清楚；句与句之间没有连接，推进弱，记 3 分。",
        grammar: "一处主谓一致错误；其余是简单句，没有从句和句式变化，记 3 分。",
        vocab: "very / good / busy 反复出现，用词贫乏，记 1 分。",
        punct: "一处小写 i；句号使用基本正确，记 1 分。"
      },
      essay: {
        title: "The person I admire",
        paras: [
          ["The person I admire is my father."],
          [
            "He is a worker. He works in a factory. He gets up early every day. He is very busy. ",
            { t: "i", k: "del", ty: "标点 · 大小写", note: "句首字母必须大写。", fix: "I" },
            " think he is a good man."
          ],
          [
            "He often helps me with my homework. He is good at maths. ",
            { t: "When I have a question, he always answers it.", k: "hi", ty: "语法 · 从句", note: "全文唯一一个从句，也是最有语法含量的一句。", fix: "" },
            " He never gets angry with me."
          ],
          ["I want to be a person like him. He is my hero."]
        ]
      },
      issues: [
        { orig: "i think", ty: "标点 · 大小写", fix: "I think", why: "句首字母必须大写。" },
        { orig: "He always answer my question.", ty: "语法 · 主谓一致", fix: "He always answers my questions.", why: "第三人称单数，动词加 s；question 用复数。" },
        { orig: "He is a worker. He works in a factory. He gets up early every day.", ty: "结构 · 句间", fix: "He works in a factory and gets up early every day.", why: "连续短句可以合并，去掉重复的主语。" },
        { orig: "He is very busy.", ty: "词汇 · 重复", fix: "He is busy with long shifts.", why: "very + 形容词用得太密，换一个具体说法。" }
      ],
      strengths: [
        { en: "When I have a question, he always answers it.", why: "全文唯一一个从句，说明学生会用 when 引导时间状语。", use: "写“每当……就……”时用 when。" },
        { en: "He never gets angry with me.", why: "一句话写出性格，比 very patient 更具体。", use: "写人物性格时，用行为代替形容词。" },
        { en: "I want to be a person like him.", why: "结尾照应开头，结构完整。", use: "结尾用 I want to be a person like ... 收束。" }
      ],
      upgrades: [
        { from: "very busy", to: "busy with long shifts", zh: "忙着倒班。" },
        { from: "good at maths", to: "quick with numbers", zh: "对数字很敏感。" },
        { from: "helps me with my homework", to: "walks me through my homework", zh: "一步步给我讲作业。" }
      ],
      chunks: [
        { en: "help sb. with sth.", zh: "帮某人做某事", ex: "He often helps me with my homework." },
        { en: "be good at", zh: "擅长", ex: "He is good at maths." },
        { en: "get angry with sb.", zh: "生某人的气", ex: "He never gets angry with me." },
        { en: "want to be", zh: "想成为", ex: "I want to be a person like him." }
      ],
      rewrite:
        "The person I admire is my father. He works in a factory and gets up early every day, even when the shift starts before sunrise. He is good at maths, so when I have a question, he always answers it patiently. He never gets angry with me. I want to be a person like him — someone who is quiet, steady and kind.",
      fixes: {
        now: [
          "i think 改成 I think，一处大小写错误。",
          "He always answer 改成 answers，动词加 s。"
        ],
        then: [
          "把第二段五个短句合成两句，用 and / because 连接。",
          "补一个具体事例：他哪一次帮了你、怎么帮的。"
        ]
      },
      merge: [
        { prompt: "合并 “He works in a factory. He gets up early every day.”", answer: "He works in a factory and he gets up early every day." },
        { prompt: "用 when 合并 “I have a question. He always answers it.”", answer: "When I have a question, he always answers it." }
      ]
    },
    {
      id: "s-014",
      no: "014",
      name: "王砚秋",
      time: "13:31",
      submitted: "2026-03-28 13:31",
      status: "pending",
      scores: null,
      summary: "",
      essay: {
        title: "The person I admire",
        paras: [
          ["The person I admire is my aunt. She is a nurse in a small hospital."],
          ["She works at night sometimes. When she comes home, she is very tired, but she still makes breakfast for us. Last winter, many people were ill, and she worked for twelve days without a rest. She said, \u201cIf I stay at home, who will help them?\u201d"],
          ["I think she is brave. I want to learn from her. When I grow up, I want to help people too."]
        ]
      },
      issues: [],
      strengths: [],
      upgrades: [],
      chunks: [],
      rewrite: "",
      fixes: { now: [], then: [] },
      merge: []
    },
    {
      id: "s-022",
      no: "022",
      name: "沈亦舟",
      time: "13:34",
      submitted: "2026-03-28 13:34",
      status: "pending",
      scores: null,
      summary: "",
      essay: {
        title: "The person I admire",
        paras: [
          ["The person I admire is my grandfather."],
          ["He is seventy years old. He likes reading and writing. Every morning he reads the newspaper for an hour. He also writes stories for children. Some of his stories are in the school newspaper."],
          ["When I was young, he told me many stories. He said, \u201cA good story can make people brave.\u201d I am proud of him. I want to write stories like him one day."]
        ]
      },
      issues: [],
      strengths: [],
      upgrades: [],
      chunks: [],
      rewrite: "",
      fixes: { now: [], then: [] },
      merge: []
    }

  ];
  assignment.submissions = submissions;

  var letter = {
    id: "a-letter",
    title: "A letter to my future self",
    cls: "九年级（3）班",
    term: "2026 春 · 第二次月考",
    type: "英语写作 · 书信",
    due: "4 月 11 日 18:00",
    requirement:
      "给三年后的自己写一封信：① 说说现在的状态与困惑；② 描述你希望那时的自己成为什么样的人；③ 表达祝福与期待。词数 90 以上，开头和结尾已给出。",
    points: [
      { t: "说明写信目的与现在的状态", hint: "Now" },
      { t: "描述希望成为的人", hint: "Future" },
      { t: "表达祝福与期待", hint: "Wish" }
    ],
    rubric: rubric,
    bands: bands,
    submissions: [
      {
        id: "s-l-008",
        no: "008",
        name: "戴欣怡",
        time: "13:27",
        submitted: "2026-04-11 13:27",
        status: "done",
        scores: { content: 5, logic: 3, grammar: 4, vocab: 2, punct: 2 },
        summary:
          "书信格式完整，理由用了祖母生病时被医生帮助的具体记忆，读得出真诚；中段两个“I hope”并列，推进略平。",
        lever: "把“现在的困惑”补半步，再把两个 I hope 合成一句带对照的句子，16 分还会往上走。",
        task: [
          { state: "done", evidence: "I am writing this letter on a rainy Friday. I am in Grade 9 now..." },
          { state: "done", evidence: "I hope you have become a doctor. ... I want to help people in the same way." },
          { state: "done", evidence: "I wish you a happy life. Please don't forget the girl who wrote this letter." }
        ],
        evidence: {
          content: "三点都写到，但“现在的困惑”只有一句 worry about my grades，略单薄。",
          logic: "按“现在—未来—祝福”推进，段间只有 but / and，过渡偏弱，记 3 分。",
          grammar: "句子准确，有一处时间状语从句；其余仍以简单句为主，记 4 分。",
          vocab: "用词准确，rainy Friday、call your family 有生活感，但缺少贴切搭配，记 2 分。",
          punct: "书信称呼、落款、标点都正确。"
        },
        essay: {
          title: "A letter to my future self",
          paras: [
            ["Dear future me,"],
            ["I am writing this letter on a rainy Friday. I am in Grade 9 now, and I am busy with my exams. Sometimes I worry about my grades, but I know I must keep going."],
            [
              "I hope you have ",
              { t: "became", k: "del", ty: "语法 · 时态", note: "have 后面要用过去分词；become 的过去分词还是 become。", fix: "become" },
              " a doctor. When I was young, my grandmother was often ill, and the doctors helped her a lot. I want to ",
              { t: "help people in the same way", k: "q", ty: "表达 · 可升级", note: "in the same way 稍绕，直接说 do the same for others 更利落。", fix: "do the same for others" },
              ". I hope you still like reading and still call your family every week."
            ],
            [
              "I wish you a happy life. ",
              { t: "Please don't forget the girl who wrote this letter.", k: "hi", ty: "词汇 · 表达", note: "结尾用一个具体形象收束，比 “I hope you are happy” 有余味。", fix: "" }
            ],
            ["Yours,"],
            ["Xinyi"]
          ]
        },
        issues: [
          { orig: "have became", ty: "语法 · 时态", fix: "have become", why: "完成时用过去分词，became 是过去式。" },
          { orig: "I am in Grade 9 now, and I am busy with my exams.", ty: "结构 · 句间", fix: "I'm in Grade 9 now, busy with my exams.", why: "两个分句都短，第二句可省略主语和 be 动词。" }
        ],
        strengths: [
          { en: "When I was young, my grandmother was often ill, and the doctors helped her a lot.", why: "时间状语从句加并列，理由因此站得住。", use: "写“为什么敬佩”时，用 when 引出一件真事。" },
          { en: "Please don't forget the girl who wrote this letter.", why: "结尾用一个具体形象收束，有余味。", use: "书信结尾可以留一个画面，不必只说祝福。" },
          { en: "call your family every week", why: "一个具体动作，比“be a good person”实在。", use: "写希望时，用可执行的小动作。" }
        ],
        upgrades: [
          { from: "busy with my exams", to: "up to my ears in revision", zh: "复习忙得不可开交。" },
          { from: "helped her a lot", to: "looked after her for weeks", zh: "照顾了她好几个星期。" },
          { from: "I wish you a happy life.", to: "I hope life is kind to you.", zh: "愿生活待你温柔。" }
        ],
        chunks: [
          { en: "be busy with", zh: "忙于……", ex: "I am busy with my exams these days." },
          { en: "worry about", zh: "担心……", ex: "Sometimes I worry about my grades." },
          { en: "in the same way", zh: "以同样的方式", ex: "They helped my grandmother, and I want to help others in the same way." },
          { en: "keep going", zh: "继续坚持", ex: "I know I must keep going." }
        ],
        rewrite:
          "Dear future me,\nI am writing on a rainy Friday, up to my ears in revision. Sometimes I worry about my grades, but I keep going. I hope you have become a doctor. When I was young, my grandmother was often ill, and the doctors looked after her for weeks; I want to do the same for others. I hope you still read every night and call your family every week. I hope life is kind to you — and please don't forget the girl who wrote this letter.\nYours,\nXinyi",
        fixes: {
          now: ["have became 改成 have become，一处时态错误。", "把两个短句合成一句：I'm in Grade 9 now, busy with my exams."],
          then: ["补一句“现在的困惑”的具体内容，比如害怕考不上理想高中。", "两个 I hope 可合成一句带 not only 的并列。"]
        },
        merge: [
          { prompt: "用 although 合并 “I worry about my grades. I keep going.”", answer: "Although I worry about my grades, I keep going." }
        ]
      },
      {
        id: "s-l-039",
        no: "039",
        name: "张蕴馨",
        time: "13:29",
        submitted: "2026-04-11 13:29",
        status: "done",
        scores: { content: 6, logic: 4, grammar: 4, vocab: 2, punct: 2 },
        summary:
          "书信语气自然，有具体的此刻场景，也有“Most of all”的收束；句子还偏简单，细节可以再落一件小事。",
        lever: "把“kind”那句落到一件具体的小事上，18 分会更稳。",
        task: [
          { state: "done", evidence: "Right now I am preparing for the high school entrance exam." },
          { state: "done", evidence: "I hope you are studying in a city you like. ... still sing in the school choir..." },
          { state: "done", evidence: "Most of all, I hope you are kind — to others and to yourself." }
        ],
        evidence: {
          content: "三点齐全，场景具体，称呼与落款规范，116 词。",
          logic: "由现在写到未来，最后用 Most of all 收束，有层次，记 4 分。",
          grammar: "准确，含比较结构和破折号插入；其余仍以简单句为主，记 4 分。",
          vocab: "kind、laugh loudly 等词准确，但缺少更亮的搭配，记 2 分。",
          punct: "标点规范，破折号使用得当。"
        },
        essay: {
          title: "A letter to my future self",
          paras: [
            ["Dear me in 2029,"],
            ["How are you? I am writing to you from a small desk by the window."],
            [
              "Right now I am preparing for the high school entrance exam. ",
              { t: "I am not the best student in my class, but I keep trying.", k: "hi", ty: "结构 · 对照", note: "一退一进，把现在的状态写得很稳。", fix: "" },
              " Sometimes I feel tired, but I never think of giving up."
            ],
            [
              "I hope you are studying in a city you like. I hope you still sing in the school choir, and still laugh loudly with your friends. ",
              { t: "Most of all, I hope you are kind — to others and to yourself.", k: "hi", ty: "词汇 · 表达", note: "Most of all 收束全文，破折号后的补充让句子有分量。", fix: "" }
            ],
            ["See you in three years."],
            ["Yours,"],
            ["Yunxin"]
          ]
        },
        issues: [
          { orig: "I never think of giving up.", ty: "词汇 · 搭配", fix: "I never give up.", why: "think of doing 在这里绕，直接说 never give up 更有力。" },
          { orig: "Right now I am preparing for the high school entrance exam.", ty: "词汇 · 可升级", fix: "Right now I'm revising for the high school entrance exam.", why: "revising 更贴合“备考”的语境。" }
        ],
        strengths: [
          { en: "I am not the best student in my class, but I keep trying.", why: "一退一进的对照，把状态写稳了。", use: "写自我介绍时，用 not the best ... but ...。" },
          { en: "Most of all, I hope you are kind — to others and to yourself.", why: "Most of all 收束，破折号补出第二层意思。", use: "书信结尾用 Most of all 提一条最重要的期待。" },
          { en: "laugh loudly with your friends", why: "声音和动作都在，画面具体。", use: "写回忆或期待时，加一个声音细节。" }
        ],
        upgrades: [
          { from: "How are you?", to: "I hope this letter finds you well.", zh: "愿你收到信时一切都好。" },
          { from: "I keep trying", to: "I keep showing up", zh: "我一直在坚持。" },
          { from: "See you in three years.", to: "See you on the other side of these three years.", zh: "三年之后，我们再见。" }
        ],
        chunks: [
          { en: "look forward to", zh: "期待……", ex: "I look forward to meeting you in 2029." },
          { en: "most of all", zh: "最重要的是", ex: "Most of all, I hope you are happy." },
          { en: "give up", zh: "放弃", ex: "I never give up, even when I feel tired." },
          { en: "be kind to", zh: "对……友善", ex: "Be kind to others and to yourself." }
        ],
        rewrite:
          "Dear me in 2029,\nI hope this letter finds you well. I am writing from a small desk by the window, revising for the high school entrance exam. I am not the best student in my class, but I keep showing up. I hope you are studying in a city you like, still singing in the school choir and still laughing loudly with your friends. Most of all, I hope you are kind — to others and to yourself.\nSee you on the other side of these three years.\nYours,\nYunxin",
        fixes: {
          now: ["I never think of giving up 改成 I never give up。", "Right now 后面可以用 revising，更贴合备考。"],
          then: ["把“kind”落到一件小事：比如每周给家里打电话。", "结尾 See you 可以再具体一点，写成一句约定。"]
        },
        merge: [
          { prompt: "用 Most of all 合并 “I hope you travel. I hope you are kind.”", answer: "Most of all, I hope you are kind." }
        ]
      }
    ]
  };

  var season = {
    id: "a-season",
    title: "My favourite season",
    cls: "九年级（3）班",
    term: "2026 春 · 单元测",
    type: "英语写作 · 描写",
    due: "5 月 9 日 18:00",
    requirement:
      "以 “My favourite season” 为题写一篇短文：① 你最喜欢的季节；② 两到三个理由（景物、活动、感受）；③ 这个季节给你的意义。词数 80 以上。",
    points: [
      { t: "点明最喜欢的季节", hint: "Which" },
      { t: "给出两到三个理由", hint: "Why" },
      { t: "写出这个季节的意义", hint: "Meaning" }
    ],
    rubric: rubric,
    bands: bands,
    submissions: [
      {
        id: "s-s-017",
        no: "017",
        name: "林一鸣",
        time: "13:31",
        submitted: "2026-05-09 13:31",
        status: "done",
        scores: { content: 4, logic: 3, grammar: 3, vocab: 1, punct: 1 },
        summary:
          "季节和两个理由都写到了，但通篇是 “I can...” 的清单，句子短、重复多，读起来缺少层次。",
        lever: "把三个 I can 合成一句，再补一个具体画面，内容分就能到 5。",
        task: [
          { state: "done", evidence: "My favourite season is winter." },
          { state: "partial", evidence: "只有“穿外套、堆雪人、领红包”这样的活动罗列，缺少景物与感受的描写。" },
          { state: "partial", evidence: "结尾只有 I am very happy in winter，没有写出这个季节的意义。" }
        ],
        evidence: {
          content: "季节与两个理由都在，但缺少具体描写，理由只有活动清单，记 4 分。",
          logic: "按“季节—活动—节日—总结”排列，句与句之间没有连接，记 3 分。",
          grammar: "三处 I can 并列，无从句，属简单句堆叠，记 3 分。",
          vocab: "winter / cold / snow / white 反复出现，用词贫乏，记 1 分。",
          punct: "句号使用正确，但通篇几乎没有逗号，记 1 分。"
        },
        essay: {
          title: "My favourite season",
          paras: [
            ["My favourite season is winter."],
            [
              "In winter, it is cold. I can wear my coat and ",
              { t: "make a snowman with my friends", k: "hi", ty: "词汇 · 细节", note: "全文最有画面的一笔，具体活动比 “very happy” 有用。", fix: "" },
              ". The snow is white and beautiful. We play for a long time."
            ],
            [
              "Winter has a festival. The Spring Festival is in winter. ",
              { t: "I can get red packets. I can eat dumplings with my family.", k: "q", ty: "结构 · 句间", note: "两个 I can 可以合并成一句，读起来更顺。", fix: "I can get red packets and eat dumplings with my family." }
            ],
            [
              "Winter is my favourite season. I am very happy in winter. ",
              { t: "i", k: "del", ty: "标点 · 大小写", note: "句首字母必须大写。", fix: "I" },
              " like winter very much."
            ]
          ]
        },
        issues: [
          { orig: "i like winter", ty: "标点 · 大小写", fix: "I like winter", why: "句首字母必须大写。" },
          { orig: "I can get red packets. I can eat dumplings with my family.", ty: "结构 · 句间", fix: "I can get red packets and eat dumplings with my family.", why: "两个短句可以合并，去掉重复的主语和情态动词。" },
          { orig: "The snow is white and beautiful.", ty: "词汇 · 可升级", fix: "The snow covers the roofs and the trees.", why: "用具体画面代替 white and beautiful 两个形容词。" }
        ],
        strengths: [
          { en: "make a snowman with my friends", why: "具体活动，比“I like winter”有画面。", use: "写季节时，用一件能做的小事。" },
          { en: "I can get red packets.", why: "写出了中国学生真实的春节记忆。", use: "写节日时，抓一个只有本地人才有的细节。" },
          { en: "We play for a long time.", why: "简单但真实，说明玩得开心。", use: "用时间长度暗示感受。" }
        ],
        upgrades: [
          { from: "very happy", to: "happier than in any other season", zh: "比别的季节都开心。" },
          { from: "cold", to: "freezing", zh: "冷得刺骨。" },
          { from: "white and beautiful", to: "quiet and white", zh: "安静而洁白。" }
        ],
        chunks: [
          { en: "make a snowman", zh: "堆雪人", ex: "I can make a snowman with my friends." },
          { en: "get red packets", zh: "收红包", ex: "Children can get red packets at the Spring Festival." },
          { en: "be full of", zh: "充满……", ex: "The garden is full of snow." },
          { en: "remind sb. of", zh: "让某人想起……", ex: "Winter reminds me of my childhood." }
        ],
        rewrite:
          "My favourite season is winter. In my city it is freezing, but the streets are quiet and white. I can wear my coat and make a snowman with my friends, and we play until our hands turn red. Winter also brings the Spring Festival: I can get red packets and eat dumplings with my family. I am happier in winter than in any other season.",
        fixes: {
          now: ["i like winter 改成 I like winter。", "两个 I can 合并成一句。"],
          then: ["补一个具体的景物，比如雪落在屋顶和树上。", "结尾写出意义：冬天让我想起小时候。"]
        },
        merge: [
          { prompt: "合并 “I can wear my coat. I can make a snowman with my friends.”", answer: "I can wear my coat and make a snowman with my friends." }
        ]
      },
      {
        id: "s-s-008",
        no: "008",
        name: "戴欣怡",
        time: "13:33",
        submitted: "2026-05-09 13:33",
        status: "done",
        scores: { content: 6, logic: 3, grammar: 4, vocab: 2, punct: 2 },
        summary:
          "开头一句就把秋天的气质定住了；osmanthus 和南瓜地两处细节，把“喜欢”落到了感官上。",
        lever: "把第三段的道理句提到开头当纲，全文会更像一篇完整的文章。",
        task: [
          { state: "done", evidence: "My favourite season is autumn." },
          { state: "done", evidence: "叶子、桂花、南瓜和橘子，景象与活动都有。" },
          { state: "done", evidence: "Autumn reminds me that good things take time." }
        ],
        evidence: {
          content: "三点齐全，细节具体，108 词。",
          logic: "由景到事再到理，顺序自然；段间过渡靠段落本身，连接词偏少，记 3 分。",
          grammar: "准确，有定语从句和时间状语从句；句式仍不算丰富，记 4 分。",
          vocab: "osmanthus、harvest 等词准确，但整体仍偏朴素，记 2 分。",
          punct: "标点规范。"
        },
        essay: {
          title: "My favourite season",
          paras: [
            ["My favourite season is autumn."],
            [
              "Autumn in my city is ",
              { t: "short but gentle", k: "q", ty: "词汇 · 可升级", note: "short 与 gentle 搭配略生硬，brief 更书面。", fix: "brief but gentle" },
              ". The leaves turn yellow, and ",
              { t: "the wind smells of osmanthus", k: "hi", ty: "词汇 · 细节", note: "把季节写成了气味，是全文最亮的一笔。", fix: "" },
              ". I like to walk home slowly on those evenings, when the sky is clear and the streets are quiet."
            ],
            ["Autumn is also a season of harvest. My grandfather's garden is full of pumpkins and oranges. We pick them together and share them with our neighbours."],
            [
              "Autumn reminds me that ",
              { t: "good things take time", k: "hi", ty: "词汇 · 表达", note: "一句短话把季节和个人体会扣在一起。", fix: "" },
              ". I love it for its calm and its patience."
            ]
          ]
        },
        issues: [
          { orig: "short but gentle", ty: "词汇 · 搭配", fix: "brief but gentle", why: "short 与 gentle 搭配略生硬，brief 更书面。" },
          { orig: "I like to walk home slowly on those evenings", ty: "词汇 · 搭配", fix: "I like walking home slowly on those evenings", why: "写习惯性的喜欢，用 like doing 更自然。" }
        ],
        strengths: [
          { en: "the wind smells of osmanthus", why: "用气味写季节，比“very beautiful”具体得多。", use: "写景时调动一种感官，不只写“好看”。" },
          { en: "good things take time", why: "一句短话把季节和个人体会扣在一起。", use: "结尾用一句可记住的话点题。" },
          { en: "short but gentle", why: "两个形容词一抑一扬，句子有节奏。", use: "用 but 连接一对相反的形容词。" }
        ],
        upgrades: [
          { from: "short", to: "brief", zh: "短暂的。" },
          { from: "We pick them together", to: "We gather them together", zh: "我们一起收果子。" },
          { from: "I love it for its calm and its patience.", to: "I love it for its quiet patience.", zh: "我爱它的安静与耐心。" }
        ],
        chunks: [
          { en: "smell of", zh: "有……的气味", ex: "The wind smells of osmanthus." },
          { en: "be full of", zh: "充满……", ex: "The garden is full of pumpkins and oranges." },
          { en: "remind sb. that ...", zh: "让某人明白……", ex: "Autumn reminds me that good things take time." },
          { en: "take time", zh: "需要时间", ex: "Good things take time." }
        ],
        rewrite:
          "My favourite season is autumn. In my city it is brief but gentle: the leaves turn yellow, the wind smells of osmanthus, and the streets are quiet on my way home. Autumn is also a season of harvest. My grandfather's garden is full of pumpkins and oranges, and we gather them and share them with our neighbours. Autumn reminds me that good things take time. I love it for its quiet patience.",
        fixes: {
          now: ["short but gentle 改成 brief but gentle。", "like to walk 改成 like walking，写习惯更自然。"],
          then: ["把 good things take time 提到开头当纲，结尾再回应。", "第三段可加一句听觉细节，比如落叶的声音。"]
        },
        merge: [
          { prompt: "用 not only ... but also ... 合并 “Autumn is a season of harvest. Autumn is a season of calm.”", answer: "Autumn is not only a season of harvest but also a season of calm." }
        ]
      }
    ]
  };

  var assignments = [assignment, letter, season];


  return {
    assignment: assignment,
    assignments: assignments,
    submissions: submissions,
    standardPrompt: standardPrompt,
    rubric: rubric,
    rubricTotal: RUBRIC.TOTAL,
    bands: bands
  };
})();
