const COMPLEMENTARY_PAIRS = [
  [["react", "next.js", "nextjs", "vue", "angular", "svelte", "tailwind", "typescript", "javascript"], ["node.js", "nodejs", "express", "nest.js", "nestjs", "python", "django", "fastapi", "go", "golang", "java", "spring", "mongodb", "postgresql", "postgres"]],
  [["node.js", "nodejs", "express", "python", "go", "golang", "java", "mongodb", "postgresql", "postgres", "redis"], ["docker", "kubernetes", "k8s", "aws", "gcp", "azure", "terraform", "devops", "linux", "ci/cd"]],
  [["python", "pytorch", "tensorflow", "langchain", "ml", "ai", "data science"], ["react", "next.js", "nextjs", "fastapi", "node.js", "nodejs", "typescript", "docker", "postgresql"]],
  [["flutter", "react native", "swift", "kotlin", "android", "ios"], ["node.js", "nodejs", "firebase", "graphql", "go", "python", "postgresql", "mongodb"]],
  [["figma", "ui/ux", "design", "product design"], ["react", "next.js", "nextjs", "flutter", "react native", "typescript", "tailwind"]],
];

const normalizeList = (arr = []) =>
  Array.isArray(arr)
    ? arr.map((item) => String(item || "").trim().toLowerCase()).filter(Boolean)
    : [];

const buildSkillSet = (skills = []) => new Set(normalizeList(skills));

/** Exact skill overlap percentage preserved for API backward compatibility. */
const calcCompatibility = (mySkills = [], theirSkills = [], precomputedMySet = null) => {
  if (!mySkills.length || !theirSkills.length) return 0;
  const mine = precomputedMySet || buildSkillSet(mySkills);
  let overlap = 0;
  for (let i = 0; i < theirSkills.length; i += 1) {
    if (mine.has(String(theirSkills[i] || "").toLowerCase())) overlap += 1;
  }
  return Math.round((overlap / Math.max(mine.size, theirSkills.length)) * 100);
};

/** Precompute normalized lookup sets once per feed/search request. */
const buildMatchContext = (user = {}) => ({
  skills: normalizeList(user.skills),
  skillSet: buildSkillSet(user.skills),
  goalSet: buildSkillSet(user.lookingFor),
  city: typeof user.city === "string" ? user.city.trim().toLowerCase() : "",
});

const hasComplementaryPair = (mySet, theirSet) => {
  for (let i = 0; i < COMPLEMENTARY_PAIRS.length; i += 1) {
    const [groupA, groupB] = COMPLEMENTARY_PAIRS[i];
    const meInA = groupA.some((s) => mySet.has(s));
    const themInB = groupB.some((s) => theirSet.has(s));
    if (meInA && themInB) return true;
    const meInB = groupB.some((s) => mySet.has(s));
    const themInA = groupA.some((s) => theirSet.has(s));
    if (meInB && themInA) return true;
  }
  return false;
};

/**
 * Multi-factor matching score (0-100): shared skills + complementary stack +
 * shared lookingFor goals + same city + profile completeness.
 */
const calcMatchProfile = (me = {}, them = {}, ctx = null) => {
  const myCtx = ctx || buildMatchContext(me);
  const theirSkills = normalizeList(them.skills);
  const theirSkillSet = new Set(theirSkills);
  const compatibility = calcCompatibility(myCtx.skills, theirSkills, myCtx.skillSet);

  let sharedSkillCount = 0;
  theirSkillSet.forEach((s) => {
    if (myCtx.skillSet.has(s)) sharedSkillCount += 1;
  });

  const complementary = myCtx.skillSet.size > 0 && theirSkillSet.size > 0
    ? hasComplementaryPair(myCtx.skillSet, theirSkillSet)
    : false;

  // 1. Skills (up to 60 pts: exact overlap + complementary full-stack synergy)
  const exactSkillPts = (compatibility / 100) * 55;
  const synergyPts = complementary ? 12 : 0;
  const skillScore = Math.min(60, exactSkillPts + synergyPts);

  // 2. Shared goals / lookingFor (up to 25 pts)
  const theirGoals = normalizeList(them.lookingFor);
  const sharedGoals = [];
  for (let i = 0; i < theirGoals.length; i += 1) {
    if (myCtx.goalSet.has(theirGoals[i]) && !sharedGoals.includes(theirGoals[i])) {
      sharedGoals.push(theirGoals[i]);
    }
  }
  const goalDenom = Math.max(myCtx.goalSet.size, theirGoals.length, 1);
  const goalScore = sharedGoals.length > 0 ? Math.min(25, (sharedGoals.length / goalDenom) * 25 + 5) : 0;

  // 3. Same city (10 pts)
  const theirCity = typeof them.city === "string" ? them.city.trim().toLowerCase() : "";
  const sameCity = Boolean(myCtx.city && theirCity && myCtx.city === theirCity);
  const locationScore = sameCity ? 10 : 0;

  // 4. Profile completeness (up to 5 pts)
  let completeness = 0;
  if (them.about && String(them.about).trim().length >= 10) completeness += 2;
  if (them.githubUrl) completeness += 2;
  if (theirSkillSet.size >= 2) completeness += 1;

  const matchScore = Math.min(100, Math.round(skillScore + goalScore + locationScore + completeness));

  const matchReasons = [];
  if (sharedSkillCount > 0) {
    matchReasons.push(`${sharedSkillCount} shared skill${sharedSkillCount > 1 ? "s" : ""}`);
  }
  if (complementary) matchReasons.push("Complementary tech stack");
  if (sharedGoals.length > 0) matchReasons.push(`Aligned goal: ${sharedGoals[0]}`);
  if (sameCity) matchReasons.push(`Same city: ${them.city.trim()}`);

  return {
    compatibility,
    matchScore,
    matchReasons: matchReasons.slice(0, 3),
  };
};

module.exports = { calcCompatibility, buildSkillSet, buildMatchContext, calcMatchProfile };
