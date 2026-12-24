// Theme assignment for the star map (库星图).
//
// The episodes API has no theme field, so classification lives here:
// episode id -> theme key. When a new episode is ingested, add one line
// below; episodes missing from this map render in the 未分类 cluster
// instead of disappearing.
//
// Themes and assignments carried over from the 2026-12-19 library
// constellation (75 episodes), plus the 2026-12-20 梁津晶 live replay.
// Last synced with the library: 2026-12-23 (76 episodes).

export interface StarTheme {
  key: string;
  name: string;
  color: string;
}

export const STAR_THEMES: StarTheme[] = [
  { key: "ai", name: "AI 与智能体", color: "#38bdf8" },
  { key: "meaning", name: "意义、心智与人生", color: "#f472b6" },
  { key: "software", name: "软件设计与工程", color: "#a78bfa" },
  { key: "writing", name: "学习、写作与表达", color: "#fbbf24" },
  { key: "startup", name: "创业、财富与领导", color: "#f97316" },
  { key: "science", name: "科学、人与行为", color: "#34d399" },
  { key: "society", name: "社会、道德与权力", color: "#fb7185" },
];

export const UNCLASSIFIED_THEME: StarTheme = {
  key: "unclassified",
  name: "未分类",
  color: "#a1a1aa",
};

export const EPISODE_THEMES: Record<string, string> = {
  // AI 与智能体
  "a500e95a-151f-4ca6-9d5c-95413512366a": "ai", // From Vibes To Data  Evaluating Agents on Your Real Work
  "5b3e0040-fd86-47c0-af60-840fd626760f": "ai", // Orca CEO，分享硅谷AI高手们，如何管理数百AI为自己工作？
  "9626a447-1510-401d-b12c-128f6e3a5d74": "ai", // Elon Musk Just Laid Out the Next 18 Months (Full New Intervi
  "c42ce05f-9300-42a0-91c4-7528f959c640": "ai", // Meta’s Muse: Inside the launch of the most successful consum
  "091796a2-2ab0-4ca0-816d-e623d5dc6235": "ai", // All Code Is Slop (Except Mine) — Lauren Tan, SpaceXSI
  "a61bbcab-93b6-41ad-a79f-09284dd122af": "ai", // Inside Google DeepMind: AGI, Robotics, & World Models Explai
  "cb252cc4-24f0-419b-a7a1-988c32228ec4": "ai", // Adobe's Chief Product Officer on How AI Will Transform Creat
  "c57b2b69-52cd-4a66-a1a5-fc28c693d208": "ai", // No Priors Ep. 128 | With Andrew Ng, Managing General Partner
  "bb5f434e-0f0d-465c-89ae-fdf74b2cc1cb": "ai", // Vibe-Coding an Attention Firewall, w/ Steve Newman, creator 
  "4e78f61d-a6de-41dd-aa76-9b01b221fe32": "ai", // OpenAI's Greg Brockman: Why Human Attention Is the New Bottl
  "b8d64849-b873-4dfd-866a-3c90c89ca358": "ai", // John Collison - OpenAI's @sama joined me at the pub (and had
  "5514fc9a-b63e-4306-8a50-175cb147defd": "ai", // 找刚入职 Manus 的余一聊感受：好快乐啊，好快乐啊，好快乐啊
  "06516832-c1fc-4e1d-a118-d576e09b4c71": "ai", // 翁家翌：OpenAI，GPT，强化学习，Infra，后训练，天授，tuixue，开源，CMU，清华｜WhynotTV P
  "0213bcef-dcda-4743-a2e3-7466cb41f40f": "ai", // 爆肝制作21天！65分钟带你一口气吃透整个AI产业！从芯片里的一次矩阵乘法，一路讲到数据中心背后的核电站！
  "00bc2e87-57d8-4c23-94b7-c7737341f9b0": "ai", // AI 将如何改变科研与职业选择：Jascha Sohl-Dickstein 给年轻研究者的建议
  "ab3b1952-5ad4-4073-9a10-9306c15999a2": "ai", // 当所有人都有 AI：Miles Cranmer 谈如何避免“AI 脑腐”并把工具变成学习的加速器
  "5ecf1a1b-3f2a-46b4-9454-c32c8cc18393": "ai", // How to scale intent, quality, and artistry with Al | Katie D
  "5c086882-74f5-4a91-821e-5be5d806d67d": "ai", // 赛博永生/vct - 孙宇晨最新深度采访完整版：看空BTC，看空纳指，观望ETH，看好AI应用，不玩A股... 严肃分享
  "3f1caf15-9124-4f57-981e-47279975a701": "ai", // Code with Claude 实战合集：提示工程、编码工作流、Agent 架构与长期记忆
  "0f3fceeb-5804-4498-9c53-9f4496f9de32": "ai", // Build vs. Buy a Company Brain: Gorgias and Slite Open Up The
  "2a1ff68e-7595-40f6-a6c7-845ac1d5c6aa": "ai", // David Silver and Lasse Espeholt of Ineffable Intelligence: A
  "7c09a6f4-f252-4d4c-b9b7-baebb4cfba94": "ai", // Cheeky Pint: Mark Zuckerberg & Alexandr Wang on Muse Wonder
  "9cebfc16-6fdf-4fa8-8a6e-f43e457c7dc9": "ai", // Stanford CS146S: How Always-On Agents Work — Lee Robinson
  "33525134-c3fc-4a4a-bc81-fff9242d82ab": "ai", // Lauren Tan: 2500 PRs in One Month at SpaceX AI
  "b734fc8a-c567-49e1-82bd-0d7ba0ec5caf": "ai", // Orca CEO梁津晶直播回放：400个AI降到100个，硅谷高手到底怎么用AI？
  // 意义、心智与人生
  "5697ee3a-5f0b-4eaa-bcd1-5823f1ef63d8": "meaning", // Andrew Huberman: Focus, Controversy, Politics, and Relations
  "4d256117-6e51-4e28-bcb5-69bca7fdf2dc": "meaning", // Sean Kelly: Existentialism, Nihilism, and the Search for Mea
  "4d476dc2-6209-41bc-bb48-1180092c687e": "meaning", // John Vervaeke: Meaning Crisis, Atheism, Religion & the Searc
  "4621cb1c-3457-49e7-9337-3de56e16e1c5": "meaning", // Annaka Harris: Free Will, Consciousness, and the Nature of R
  "ac534821-4b64-48db-8ae7-7b688c5806fd": "meaning", // Charan Ranganath: Human Memory, Imagination, Deja Vu, and Fa
  "aec7cb6e-5a20-438d-80f7-fa651a6a90a2": "meaning", // Tim Urban: Tribalism, Marxism, Liberalism, Social Justice, a
  "68f86cf0-6053-4e22-94d9-5ffe431650bd": "meaning", // Susan Cain: The Power of Introverts and Loneliness | Lex Fri
  "abf737c9-2944-4c6c-917b-0cd487cc0b06": "meaning", // Chris Voss: FBI Hostage Negotiator | Lex Fridman Podcast #36
  "c6d00ac0-9fe5-46bc-90b1-e08077425d1e": "meaning", // Cal Newport: Deep Work, Focus, Productivity, Email, and Soci
  "071e83cc-0d49-41c8-8f99-fba1da6623f9": "meaning", // You Need a Theme, Not a Goal
  "1d9ee1c1-cedc-4f11-9040-0c3fbec44277": "meaning", // The 7 Habits of Highly Miserable People
  "772cf580-ec57-47e9-962a-cd109ae3d51f": "meaning", // Music and Life - Alan Watts
  "c9210ca1-04ac-426e-a35b-938a06285e25": "meaning", // The Century of the Self (Full Adam Curtis Documentary)
  "cc777b10-6759-41bd-a023-c1d52c311da8": "meaning", // Alain de Botton: Status Anxiety
  "b7815545-ca13-41d8-96ef-b7f4569ce68b": "meaning", // Controlling Your Dopamine For Motivation, Focus & Satisfacti
  // 软件设计与工程
  "a17db177-c9b3-4786-b2d6-8a8d1e85747b": "software", // Jonathan Blow: Video Games and the Human Condition
  "5e107c3f-8554-4f6c-b217-65858d4c5528": "software", // Founder School Session: The Future Doesn't Have to Be Increm
  "26561ba0-0368-4c82-af43-142342c84997": "software", // Bret Victor - Media for Thinking the Unthinkable
  "17c5e5a9-2809-4bf0-bbd7-244c6a1d891c": "software", // Bret Victor - The Humane Representation of Thought
  "594187fc-514e-4776-afd0-40bbd88d8391": "software", // Principles of Technology Leadership | Bryan Cantrill | Monkt
  "bc7a209d-1f16-40e9-8936-8c62f1e85ed8": "software", // "The Mess We're In" by Joe Armstrong
  "332e5950-5379-4025-bccc-f0c9026adb63": "software", // Hammock Driven Development - Rich Hickey
  "bc652d6e-935c-46cc-a8d1-89b2179d0fee": "software", // A Philosophy of Software Design | John Ousterhout | Talks at
  "17ecc09f-73a7-430e-8282-d69f5efa7e20": "software", // Preventing the Collapse of Civilization / Jonathan Blow (The
  "73f2cbe9-9af2-469e-a690-6d4fd7d2ac7d": "software", // RailsConf 2014 - All the Little Things by Sandi Metz
  "3c3bf864-3749-4adf-8cfa-fcaa53c46203": "software", // "Simple Made Easy" - Rich Hickey (2011)
  "fd2341c8-f4ba-4ff0-a4b6-1f48a75e39db": "software", // Velocity NY 2013:   Richard Cook, "Resilience In Complex Ada
  "f29bb4e2-272a-41ca-a1a2-6798e16c33da": "software", // Alan Kay - Normal Considered Harmful
  // 学习、写作与表达
  "1d752f85-1727-4a01-891a-e96ccc6f3382": "writing", // Learning how to learn | Barbara Oakley | TEDxOaklandUniversi
  "be4fe7e6-7021-4126-921b-dab54b985296": "writing", // Confessions of a Converted Lecturer: Eric Mazur
  "2e496787-4939-47a0-a7af-668135b43000": "writing", // LEADERSHIP LAB: Writing Beyond the Academy 1.23.15
  "b1f31873-6abb-42b4-96f1-a0cb168f8c43": "writing", // LEADERSHIP LAB: The Craft of Writing Effectively
  "be8beb76-3757-4b6f-a884-eaed167efdf3": "writing", // Is Most Published Research Wrong?
  "2ee7f7d6-6f5e-4108-b86d-b9fb8cc11d9c": "writing", // In Search Of A Flat Earth
  "374a9702-b161-4ff8-a401-c122eed179c6": "writing", // Hamming, "You and Your Research" (June 6, 1995)
  "5d80e5b1-5f7b-430c-a2c5-0f4036ec57e5": "writing", // You've (Likely) Been Playing The Game Of Life Wrong
  "eac798b9-dab8-460f-ab24-aa0e7d8b913e": "writing", // How to Speak
  // 创业、财富与领导
  "036d0c60-dc9c-4608-bcb0-b0683c5906b3": "startup", // How To Build The Future: Paul Graham & Amjad Masad
  "b2b407bb-7370-4130-968d-89af131ff430": "startup", // How to Get Rich
  "8f57f803-2613-43ad-8428-8cd51c3578c4": "startup", // Ed Catmull, Pixar: Keep Your Crises Small
  "efa1b659-2fa1-4330-b9d6-b95767d3a43a": "startup", // Mike Monteiro: F*ck You, Pay Me
  "f41bb7c6-f11c-4fc3-af58-7ba36bd18a61": "startup", // How The Economic Machine Works by Ray Dalio
  // 科学、人与行为
  "6cda661b-8e61-43f7-93b8-30356c85dc3d": "science", // The Pleasure of Finding Things Out
  "7cc7c761-b595-4c5a-a8bc-ca8ddfbd1ad9": "science", // Essential Ideas for Parents
  "7db0366c-205c-4912-9bfb-a5412d8e7f97": "science", // 1. Introduction to Human Behavioral Biology
  "995e7e3d-59d7-4ac6-b3b7-bd683897a4bc": "science", // Stanford's Sapolsky On Depression in U.S. (Full Lecture)
  // 社会、道德与权力
  "5fcf4d64-1715-45bf-8f91-beae5c8405e3": "society", // Justice: What's The Right Thing To Do? Episode 01 "THE MORAL
  "7f728571-9fe9-46ae-b542-ee006e31dc4b": "society", // Winners Take All | Anand Giridharadas | Talks at Google
  "b2053eea-11a0-4a20-94e8-17eed76273fc": "society", // The Quantum Conspiracy: What Popularizers of QM Don't Want Y
  "00e2e190-5e03-4a3d-a23f-abbfaedf98db": "society", // Try to Rule Fairly and You'll Be Overthrown
  "df4ca8e9-75e0-486e-9366-8b25d83ccc6a": "society", // George Lakoff: Moral Politics
};
