// AI 角色名：页面上的名字、给模型的提示词、内容核对的规则共用这一份，改名只改这里和前端。
export const AI_ROLES = Object.freeze({
  guide: "看山",
  judge: "看山",
  a: "阿岚",
  b: "阿麦"
});

export const AI_ROLE_NAMES = Object.freeze([...new Set(Object.values(AI_ROLES))]);

// 内容核对发现 AI 自称“我”、角色名讲自己的经历、冒充过来人时，problems 里用这几个固定字样；
// 圆桌和看山带路看到它们会让模型重写一次。
export const SELF_VOICE_PROBLEMS = Object.freeze({
  firstPerson: "出现第一人称",
  roleExperience: "AI 角色讲亲身经历",
  identityClaim: "冒充过来人"
});
