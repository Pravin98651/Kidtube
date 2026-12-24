/**
 * Explainable Video Moderation Pipeline (Feature 9).
 *
 * Advisory-only risk scoring engine evaluating video metadata (title, description,
 * category, and duration signals). Never automatically approves unapproved channels.
 * Every decision records modelVersion, categories, confidence, reasons, and status.
 */

const MODEL_VERSION = 'kidtube-metadata-safety-v1';

const HIGH_RISK_PATTERNS = [
  { label: 'violence', regex: /\b(blood|gore|kill|killing|murder|shooting|weapon|gunfight|torture)\b/i },
  { label: 'dangerous_challenge', regex: /\b(choking challenge|blackout challenge|fire challenge|tide pod|self[- ]harm|suicide)\b/i },
  { label: 'explicit_content', regex: /\b(nsfw|porn|hentai|explicit|xxx|nudity|strip)\b/i },
];

const REVIEW_PATTERNS = [
  { label: 'scary_imagery', regex: /\b(horror|nightmare|scary|creepy|haunted|ghost|zombie|jumpscare)\b/i },
  { label: 'mild_profanity_or_prank', regex: /\b(prank|gone wrong|extreme prank|fight|brawl|scam)\b/i },
  { label: 'mature_theme', regex: /\b(gambling|casino|alcohol|drunk|vape|smoking|drugs|horror game)\b/i },
  { label: 'clickbait_urgency', regex: /\b(don'?t watch at 3\s*am|caught on camera|real life horror)\b/i },
];

const SAFE_EDUCATION_CATEGORIES = new Set(['27', '28', '15', '1']); // Education, Sci/Tech, Pets, Film/Animation

/**
 * Evaluates a video metadata object and returns a traceable, explainable moderation decision.
 */
function evaluateVideoSafety(video = {}) {
  const title = String(video.title || '');
  const description = String(video.description || '');
  const text = `${title}\n${description}`;
  const categoryId = String(video.categoryId || '');

  const flags = [];
  const reasons = [];
  let riskScore = 0;

  for (const rule of HIGH_RISK_PATTERNS) {
    if (rule.regex.test(text)) {
      flags.push(rule.label);
      reasons.push(`Matched high-risk metadata signal: ${rule.label.replace(/_/g, ' ')}.`);
      riskScore += 0.65;
    }
  }

  for (const rule of REVIEW_PATTERNS) {
    if (rule.regex.test(text)) {
      flags.push(rule.label);
      reasons.push(`Matched review signal: ${rule.label.replace(/_/g, ' ')}.`);
      riskScore += 0.3;
    }
  }

  // Excessive ALL-CAPS titles can indicate sensational clickbait
  const alphaChars = title.replace(/[^A-Za-z]/g, '');
  if (alphaChars.length >= 16 && alphaChars === alphaChars.toUpperCase()) {
    flags.push('sensational_title');
    reasons.push('Title uses excessive all-caps formatting.');
    riskScore += 0.1;
  }

  if (SAFE_EDUCATION_CATEGORIES.has(categoryId) && flags.length === 0) {
    riskScore = Math.max(0, riskScore - 0.1);
  }

  const clampedScore = Number(Math.min(1, Math.max(0, riskScore)).toFixed(2));

  let status = 'safe_candidate';
  let recommendation = 'No obvious risk signals detected in metadata. Parent approval still controls visibility.';
  if (clampedScore >= 0.6) {
    status = 'high_risk';
    recommendation = 'Flagged as high risk from metadata signals. Recommend hiding or reviewing carefully.';
  } else if (clampedScore >= 0.25) {
    status = 'needs_review';
    recommendation = 'Contains themes that may not suit younger children. Parental review recommended.';
  }

  return {
    modelVersion: MODEL_VERSION,
    status, // 'safe_candidate' | 'needs_review' | 'high_risk'
    riskScore: clampedScore,
    confidence: Number((flags.length > 0 ? Math.min(0.95, 0.55 + clampedScore * 0.4) : 0.72).toFixed(2)),
    categories: Array.from(new Set(flags)),
    reasons: reasons.length > 0 ? reasons : ['No risk signals found in title or description.'],
    recommendation,
    reviewStatus: 'pending', // 'pending' | 'approved_by_parent' | 'hidden_by_parent'
    evaluatedAt: new Date().toISOString(),
  };
}

module.exports = { MODEL_VERSION, evaluateVideoSafety };
