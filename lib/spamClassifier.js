const fs = require("fs");
const path = require("path");

// Neutral English stop words filtered out so the model focuses on informative terms.
// Words like "free", "now", "win", "urgent", and "claim" are intentionally kept.
const STOP_WORDS = new Set([
  "a", "an", "the", "and", "or", "but", "if", "then", "else", "when", "at", "by",
  "for", "with", "about", "against", "between", "into", "through", "during",
  "before", "after", "above", "below", "to", "from", "up", "down", "in", "out",
  "on", "off", "over", "under", "again", "further", "once", "here", "there",
  "where", "why", "how", "all", "any", "both", "each", "few", "more", "most",
  "other", "some", "such", "no", "nor", "not", "only", "own", "same", "so",
  "than", "too", "very", "s", "t", "can", "will", "just", "don", "should", "d",
  "ll", "m", "o", "re", "ve", "y", "is", "am", "are", "was", "were", "be",
  "been", "being", "have", "has", "had", "do", "does", "did", "of", "as", "it",
  "its", "this", "that", "these", "those", "i", "me", "my", "we", "our", "you",
  "your", "he", "him", "his", "she", "her", "they", "them", "their", "what",
  "which", "who", "whom"
]);

const URGENCY_TERMS = [
  "urgent",
  "urgently",
  "immediately",
  "act now",
  "final notice",
  "last chance",
  "expires",
  "expire",
  "suspended",
  "overdue",
  "verify",
  "limited time",
  "hurry",
  "right now",
  "don't miss",
  "action required",
  "penalty",
  "penalties",
  "arrest",
  "warning",
  "alert",
  "closed"
];

/**
 * Extract unigrams, bigrams, and lightweight spam pattern tokens from raw email text.
 * Pattern tokens capture URLs, currency amounts, percentages, and heavy punctuation.
 */
function tokenize(text) {
  const normalized = String(text || "").toLowerCase();
  const tokens = [];

  if (/https?:\/\/|www\./i.test(normalized)) {
    tokens.push("__url__");
  }
  if (/[$€£₹]\s*\d/.test(normalized)) {
    tokens.push("__currency__");
  }
  if (/\d+\s*%/.test(normalized)) {
    tokens.push("__percent__");
  }
  if ((normalized.match(/!/g) || []).length >= 2) {
    tokens.push("__multi_exclam__");
  }

  // Strip URLs before word tokenization so random domains don't pollute the vocabulary.
  const withoutUrls = normalized.replace(/https?:\/\/\S+|www\.\S+/g, " ");
  const words = (withoutUrls.match(/[a-z0-9]+/g) || []).filter(
    (w) => w.length >= 2 && !STOP_WORDS.has(w) && !/^\d+$/.test(w)
  );

  for (const word of words) {
    tokens.push(word);
  }

  // Add bigrams for short phrase cues such as "gift card", "click now", "free entry".
  for (let i = 0; i < words.length - 1; i++) {
    tokens.push(`${words[i]}_${words[i + 1]}`);
  }

  return tokens;
}

function sigmoid(z) {
  if (z >= 0) {
    const ez = Math.exp(-z);
    return 1 / (1 + ez);
  }
  const ez = Math.exp(z);
  return ez / (1 + ez);
}

/**
 * Build a sparse TF-IDF vector (Map<featureIndex, weight>) with sublinear TF and L2 norm.
 */
function vectorize(text, vocabIndex, idf) {
  const tokens = tokenize(text);
  const counts = new Map();

  for (const token of tokens) {
    const idx = vocabIndex.get(token);
    if (idx !== undefined) {
      counts.set(idx, (counts.get(idx) || 0) + 1);
    }
  }

  const vector = new Map();
  let normSq = 0;

  for (const [idx, count] of counts.entries()) {
    const tf = 1 + Math.log(count);
    const weight = tf * idf[idx];
    vector.set(idx, weight);
    normSq += weight * weight;
  }

  const norm = Math.sqrt(normSq);
  if (norm > 0) {
    for (const [idx, weight] of vector.entries()) {
      vector.set(idx, weight / norm);
    }
  }

  return vector;
}

/**
 * Train a TF-IDF + L2-regularized Logistic Regression model on labeled samples.
 */
function trainClassifier(samples, options = {}) {
  const {
    epochs = 600,
    learningRate = 2.0,
    regularization = 0.08,
    minDf = 1
  } = options;

  const docCount = samples.length;
  const docFreq = new Map();

  for (const sample of samples) {
    const uniqueTokens = new Set(tokenize(sample.text));
    for (const token of uniqueTokens) {
      docFreq.set(token, (docFreq.get(token) || 0) + 1);
    }
  }

  const vocabulary = [];
  const idf = [];

  for (const [token, df] of docFreq.entries()) {
    if (df >= minDf) {
      vocabulary.push(token);
      // Smooth IDF matching scikit-learn's TfidfVectorizer default
      idf.push(Math.log((1 + docCount) / (1 + df)) + 1);
    }
  }

  const vocabIndex = new Map(vocabulary.map((term, i) => [term, i]));
  const vectors = samples.map((s) => vectorize(s.text, vocabIndex, idf));
  const labels = samples.map((s) => s.label);

  const weights = new Float64Array(vocabulary.length);
  let bias = 0;

  for (let epoch = 0; epoch < epochs; epoch++) {
    const gradW = new Float64Array(vocabulary.length);
    let gradB = 0;

    for (let i = 0; i < docCount; i++) {
      const vec = vectors[i];
      let z = bias;
      for (const [idx, val] of vec.entries()) {
        z += weights[idx] * val;
      }
      const err = sigmoid(z) - labels[i];
      gradB += err;
      for (const [idx, val] of vec.entries()) {
        gradW[idx] += err * val;
      }
    }

    const scale = learningRate / docCount;
    bias -= scale * gradB;
    for (let j = 0; j < weights.length; j++) {
      weights[j] -= scale * (gradW[j] + regularization * weights[j]);
    }
  }

  return {
    version: 2,
    trainedAt: new Date().toISOString(),
    sampleCount: docCount,
    vocabulary,
    idf,
    weights: Array.from(weights),
    bias,
    metrics: options.metrics || null
  };
}

function formatSignalLabel(token) {
  switch (token) {
    case "__url__":
      return "External link detected";
    case "__currency__":
      return "Currency amount";
    case "__percent__":
      return "Percentage offer";
    case "__multi_exclam__":
      return "Repeated exclamation marks";
    default:
      return token.replace(/_/g, " ");
  }
}

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function analyzeRiskChecks(text) {
  const raw = String(text || "");
  const lower = raw.toLowerCase();

  const urlMatches = raw.match(/https?:\/\/\S+|www\.\S+/gi) || [];
  const currencyMatches = raw.match(/[$€£₹]\s*[\d,]+(?:\.\d{1,2})?/g) || [];
  const percentMatches = raw.match(/\b\d{1,3}\s*%/g) || [];
  const exclamationCount = (raw.match(/!/g) || []).length;

  const urgencyFound = URGENCY_TERMS.filter((term) => {
    const pattern = new RegExp(`\\b${escapeRegex(term)}\\b`, "i");
    return pattern.test(lower);
  });

  // Measure ALL-CAPS words (3+ letters) to detect shouting tone.
  const alphaWords = raw.match(/\b[A-Za-z]{3,}\b/g) || [];
  const capsWords = alphaWords.filter((w) => w === w.toUpperCase());
  const capsRatio = alphaWords.length ? capsWords.length / alphaWords.length : 0;
  const excessiveCaps = capsWords.length >= 2 || (alphaWords.length >= 4 && capsRatio >= 0.35);

  return [
    {
      id: "links",
      label: "External Links",
      flagged: urlMatches.length > 0,
      detail:
        urlMatches.length > 0
          ? `${urlMatches.length} link${urlMatches.length > 1 ? "s" : ""} found`
          : "No links found"
    },
    {
      id: "urgency",
      label: "Urgency Language",
      flagged: urgencyFound.length > 0,
      detail:
        urgencyFound.length > 0
          ? `Found: ${urgencyFound.slice(0, 3).join(", ")}`
          : "Neutral tone"
    },
    {
      id: "currency",
      label: "Money / Amounts",
      flagged: currencyMatches.length > 0,
      detail:
        currencyMatches.length > 0
          ? `${currencyMatches.length} amount${currencyMatches.length > 1 ? "s" : ""} mentioned`
          : "None detected"
    },
    {
      id: "discount",
      label: "Discount / % Claims",
      flagged: percentMatches.length > 0,
      detail:
        percentMatches.length > 0
          ? `Found: ${percentMatches.slice(0, 3).join(", ")}`
          : "None detected"
    },
    {
      id: "emphasis",
      label: "Punctuation / Caps",
      flagged: exclamationCount >= 2 || excessiveCaps,
      detail:
        exclamationCount >= 2 && excessiveCaps
          ? `${exclamationCount} "!" and heavy ALL-CAPS`
          : exclamationCount >= 2
            ? `${exclamationCount} exclamation marks`
            : excessiveCaps
              ? `${capsWords.length} ALL-CAPS words`
              : "Normal formatting"
    }
  ];
}

function getRiskLevel(spamProbability) {
  if (spamProbability >= 0.8) return { key: "high", label: "High Risk" };
  if (spamProbability >= 0.5) return { key: "medium", label: "Medium Risk" };
  if (spamProbability >= 0.25) return { key: "low", label: "Low Risk" };
  return { key: "minimal", label: "Very Low Risk" };
}

class SpamClassifier {
  constructor(modelData) {
    this.meta = {
      version: modelData.version || 1,
      trainedAt: modelData.trainedAt || null,
      sampleCount: modelData.sampleCount || 0,
      vocabularySize: modelData.vocabulary.length,
      metrics: modelData.metrics || null
    };
    this.vocabulary = modelData.vocabulary;
    this.vocabIndex = new Map(modelData.vocabulary.map((term, i) => [term, i]));
    this.idf = modelData.idf;
    this.weights = modelData.weights;
    this.bias = modelData.bias;
  }

  static load(modelPath) {
    const resolved = path.resolve(modelPath);
    if (!fs.existsSync(resolved)) {
      const err = new Error(
        `Model file not found at "${resolved}". Run "npm run train" first to generate it.`
      );
      err.code = "MODEL_NOT_FOUND";
      throw err;
    }
    const raw = fs.readFileSync(resolved, "utf8");
    return new SpamClassifier(JSON.parse(raw));
  }

  predict(text, options = {}) {
    const subject = typeof options.subject === "string" ? options.subject.trim() : "";
    const body = String(text || "").trim();
    // Weight the subject line slightly higher when provided separately, matching real filters.
    const combinedForModel = subject ? `${subject} ${subject} ${body}` : body;
    const combinedForChecks = subject ? `${subject}\n${body}` : body;

    const vec = vectorize(combinedForModel, this.vocabIndex, this.idf);
    let z = this.bias;
    const contributions = [];

    for (const [idx, val] of vec.entries()) {
      const contribution = this.weights[idx] * val;
      z += contribution;
      contributions.push({
        token: this.vocabulary[idx],
        label: formatSignalLabel(this.vocabulary[idx]),
        weight: Number(Math.abs(contribution).toFixed(3)),
        contribution
      });
    }

    const spamProbability = sigmoid(z);
    const isSpam = spamProbability >= 0.5;
    const confidence = Math.round((isSpam ? spamProbability : 1 - spamProbability) * 100);
    const spamPercent = Math.round(spamProbability * 100);
    const riskLevel = getRiskLevel(spamProbability);

    const spamSignals = contributions
      .filter((item) => item.contribution > 0.015)
      .sort((a, b) => b.contribution - a.contribution)
      .slice(0, 5)
      .map((item) => ({ label: item.label, token: item.token, weight: item.weight }));

    const safeSignals = contributions
      .filter((item) => item.contribution < -0.015)
      .sort((a, b) => a.contribution - b.contribution)
      .slice(0, 5)
      .map((item) => ({ label: item.label, token: item.token, weight: item.weight }));

    const topSignals = (isSpam ? spamSignals : safeSignals).slice(0, 4).map((s) => s.label);

    // Unigram highlight list used for safe DOM highlighting in the preview pane.
    const highlightedTerms = [];
    for (const item of [...spamSignals, ...safeSignals]) {
      if (item.token.startsWith("__") || item.token.includes("_")) continue;
      highlightedTerms.push({
        word: item.token,
        kind: spamSignals.includes(item) ? "spam" : "safe"
      });
    }

    const riskChecks = analyzeRiskChecks(combinedForChecks);
    const flaggedCount = riskChecks.filter((c) => c.flagged).length;

    return {
      result: isSpam ? "SPAM" : "NOT SPAM",
      verdictTitle: isSpam ? "Spam Detected" : "Looks Safe",
      isSpam,
      spamProbability: Number(spamProbability.toFixed(4)),
      spamPercent,
      safePercent: 100 - spamPercent,
      confidence,
      riskLevel,
      riskChecks,
      flaggedChecksCount: flaggedCount,
      topSignals,
      spamSignals,
      safeSignals,
      highlightedTerms
    };
  }
}

function saveModel(modelData, modelPath) {
  const dir = path.dirname(modelPath);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(modelPath, JSON.stringify(modelData), "utf8");
}

function evaluateClassifier(modelData, testSamples) {
  const classifier = new SpamClassifier(modelData);
  let tp = 0;
  let tn = 0;
  let fp = 0;
  let fn = 0;

  for (const sample of testSamples) {
    const pred = classifier.predict(sample.text).isSpam ? 1 : 0;
    if (pred === 1 && sample.label === 1) tp++;
    else if (pred === 0 && sample.label === 0) tn++;
    else if (pred === 1 && sample.label === 0) fp++;
    else fn++;
  }

  const total = testSamples.length;
  const accuracy = total ? (tp + tn) / total : 0;
  const precision = tp + fp ? tp / (tp + fp) : 0;
  const recall = tp + fn ? tp / (tp + fn) : 0;
  const f1 = precision + recall ? (2 * precision * recall) / (precision + recall) : 0;

  return { total, tp, tn, fp, fn, accuracy, precision, recall, f1 };
}

module.exports = {
  tokenize,
  trainClassifier,
  saveModel,
  evaluateClassifier,
  SpamClassifier
};
