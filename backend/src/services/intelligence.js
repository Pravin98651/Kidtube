/**
 * Age-Appropriate Content Intelligence (Feature 13).
 *
 * Classifies videos into educational domains and computes a Learning Diversity Score
 * (0–100) based on the distribution of watched/approved content across categories.
 */

const CATEGORY_RULES = [
  {
    category: 'science',
    label: 'Science & Discovery',
    regex: /\b(science|experiment|space|planet|rocket|astronomy|physics|chemistry|biology|dinosaur|nature|animal|ocean|volcano|earth|stem|how it works)\b/i,
  },
  {
    category: 'math',
    label: 'Mathematics & Logic',
    regex: /\b(math|maths|counting|numbers|addition|subtraction|multiplication|division|geometry|fraction|puzzle|logic|coding|programming|algorithm)\b/i,
  },
  {
    category: 'language',
    label: 'Language & Reading',
    regex: /\b(alphabet|abc|phonics|reading|story|stories|book|spelling|vocabulary|grammar|language|poem|rhyme|word)\b/i,
  },
  {
    category: 'creativity',
    label: 'Arts & Creativity',
    regex: /\b(art|draw|drawing|paint|painting|craft|diy|origami|music|song|piano|guitar|dance|build|lego|clay|sculpture|create)\b/i,
  },
  {
    category: 'general_knowledge',
    label: 'History & World',
    regex: /\b(history|geography|country|countries|culture|museum|map|world|facts|trivia|learn|educational|explore|explainer|documentary)\b/i,
  },
];

function classifyEducationalCategory(video = {}) {
  const text = `${video.title || ''} ${video.channelTitle || ''} ${video.description || ''}`;
  for (const rule of CATEGORY_RULES) {
    if (rule.regex.test(text)) {
      return { category: rule.category, label: rule.label, isEducational: true };
    }
  }
  return { category: 'entertainment', label: 'Entertainment', isEducational: false };
}

/**
 * Computes a Learning Diversity Score (0–100) using normalized Shannon entropy
 * across the 5 educational categories, weighted by the educational share of videos.
 */
function computeLearningDiversity(videos = []) {
  const counts = {
    science: 0,
    math: 0,
    language: 0,
    creativity: 0,
    general_knowledge: 0,
    entertainment: 0,
  };

  for (const video of videos) {
    const { category } = classifyEducationalCategory(video);
    counts[category] = (counts[category] || 0) + 1;
  }

  const total = videos.length;
  if (total === 0) {
    return {
      score: 0,
      totalVideos: 0,
      educationalRatio: 0,
      distribution: counts,
      topCategory: null,
      recommendation: 'Add approved channels or watch a few videos to generate learning insights.',
    };
  }

  const eduCategories = ['science', 'math', 'language', 'creativity', 'general_knowledge'];
  const eduTotal = eduCategories.reduce((sum, key) => sum + counts[key], 0);
  const educationalRatio = Number((eduTotal / total).toFixed(2));

  let entropy = 0;
  if (eduTotal > 0) {
    for (const key of eduCategories) {
      if (counts[key] > 0) {
        const p = counts[key] / eduTotal;
        entropy -= p * Math.log2(p);
      }
    }
  }
  const maxEntropy = Math.log2(eduCategories.length);
  const normalizedEntropy = maxEntropy > 0 ? entropy / maxEntropy : 0;
  const score = Math.round((normalizedEntropy * 0.6 + educationalRatio * 0.4) * 100);

  let topCategory = null;
  let topCount = 0;
  for (const [cat, count] of Object.entries(counts)) {
    if (count > topCount) {
      topCount = count;
      topCategory = cat;
    }
  }

  const missingEdu = eduCategories.filter((cat) => counts[cat] === 0);
  const recommendation =
    missingEdu.length > 0
      ? `Consider adding content covering: ${missingEdu.slice(0, 2).map((c) => c.replace(/_/g, ' ')).join(', ')}.`
      : 'Great balance across all educational categories!';

  return {
    score,
    totalVideos: total,
    educationalRatio,
    distribution: counts,
    topCategory,
    recommendation,
  };
}

module.exports = { classifyEducationalCategory, computeLearningDiversity };
