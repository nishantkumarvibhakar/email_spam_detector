const path = require("path");
const { DATASET } = require("./lib/dataset");
const {
  trainClassifier,
  saveModel,
  evaluateClassifier
} = require("./lib/spamClassifier");

// Deterministic PRNG (Mulberry32) so train/test splits are reproducible.
function createRng(seed) {
  let state = seed >>> 0;
  return () => {
    state += 0x6d2b79f5;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle(list, rng) {
  const copy = list.slice();
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function stratifiedSplit(dataset, testRatio = 0.2, seed = 42) {
  const rng = createRng(seed);
  const spam = shuffle(dataset.filter((d) => d.label === 1), rng);
  const ham = shuffle(dataset.filter((d) => d.label === 0), rng);

  const spamTestCount = Math.max(1, Math.round(spam.length * testRatio));
  const hamTestCount = Math.max(1, Math.round(ham.length * testRatio));

  return {
    train: [...spam.slice(spamTestCount), ...ham.slice(hamTestCount)],
    test: [...spam.slice(0, spamTestCount), ...ham.slice(0, hamTestCount)]
  };
}

function buildModel() {
  const { train, test } = stratifiedSplit(DATASET, 0.2, 42);

  // 1. Evaluate on a held-out 20% stratified test split.
  const evalModel = trainClassifier(train);
  const metrics = evaluateClassifier(evalModel, test);

  const savedMetrics = {
    trainSize: train.length,
    testSize: test.length,
    accuracy: Number((metrics.accuracy * 100).toFixed(1)),
    precision: Number((metrics.precision * 100).toFixed(1)),
    recall: Number((metrics.recall * 100).toFixed(1)),
    f1: Number((metrics.f1 * 100).toFixed(1)),
    confusionMatrix: {
      tp: metrics.tp,
      tn: metrics.tn,
      fp: metrics.fp,
      fn: metrics.fn
    }
  };

  // 2. Retrain on the full dataset so the served app uses all labeled examples.
  const finalModel = trainClassifier(DATASET, { metrics: savedMetrics });
  return { finalModel, savedMetrics, train, test, metrics };
}

function main() {
  const modelPath = path.join(__dirname, "model", "spam_model.json");
  const { finalModel, savedMetrics, train, test, metrics } = buildModel();
  saveModel(finalModel, modelPath);

  console.log("Model trained successfully.");
  console.log(`Saved to: ${modelPath}`);
  console.log(
    `Dataset: ${DATASET.length} emails (${train.length} train / ${test.length} test), Vocabulary: ${finalModel.vocabulary.length} features`
  );
  console.log(
    `Test Evaluation -> Accuracy: ${savedMetrics.accuracy}% | Precision: ${savedMetrics.precision}% | Recall: ${savedMetrics.recall}% | F1: ${savedMetrics.f1}%`
  );
  console.log(
    `Confusion Matrix -> TP: ${metrics.tp}, TN: ${metrics.tn}, FP: ${metrics.fp}, FN: ${metrics.fn}`
  );
}

if (require.main === module) {
  main();
}

module.exports = { buildModel };
