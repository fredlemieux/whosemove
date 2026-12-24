// whosemove site: copy button, missing-preview fallback, the survey. No dependencies.
(function () {
  "use strict";

  // A preview that fails to load gives way to the stand-in drawn behind it.
  document.querySelectorAll("[data-thumb] img").forEach(function (img) {
    function missing() {
      img.closest("[data-thumb]").classList.add("missing");
      img.hidden = true;
    }
    if (img.complete && img.naturalWidth === 0 && img.currentSrc) missing();
    img.addEventListener("error", missing);
  });

  document.querySelectorAll("[data-copy]").forEach(function (btn) {
    btn.addEventListener("click", function () {
      var el = document.getElementById(btn.getAttribute("data-copy"));
      if (!el || !navigator.clipboard) return;
      navigator.clipboard.writeText(el.innerText.replace(/\s+#.*$/gm, "")).then(function () {
        btn.textContent = "Copied";
        setTimeout(function () { btn.textContent = "Copy"; }, 1600);
      });
    });
  });

  var quiz = document.getElementById("quiz");
  if (quiz) {
    var people = {
      "gods-eye": ["The Sensible One", "You want to ship. God's-eye it is."],
      terrain: ["The Mountaineer", "You think in blast radius. Mind the ridge."],
      city: ["The Town Planner", "You think in stages. The skyline thanks you."],
      mycelium: ["The Mycologist", "You think in cultures. Bring the hand lens."],
      orbit: ["The Astronomer", "You think in orbits. Mind the gravity well."],
      sequencer: ["The Jungle Producer", "You think in bars. It has sound, so press play."]
    };
    var result = document.getElementById("quiz-result");

    quiz.addEventListener("submit", function (e) {
      e.preventDefault();
      var picks = ["q1", "q2", "q3"].map(function (q) {
        var c = quiz.querySelector('input[name="' + q + '"]:checked');
        return c ? c.value : null;
      });
      if (picks.indexOf(null) !== -1) {
        result.textContent = "Three answers, please. It's your move.";
        return;
      }
      var tally = {};
      picks.forEach(function (p) { tally[p] = (tally[p] || 0) + 1; });
      // Two the same wins. Three different answers: you contain multitudes, so you get the sensible one.
      var winner = "gods-eye";
      Object.keys(tally).forEach(function (k) { if (tally[k] >= 2) winner = k; });
      var split = Object.keys(tally).length === 3;

      document.querySelectorAll(".card.is-you").forEach(function (c) { c.classList.remove("is-you"); });
      var card = document.getElementById(winner);
      if (card) card.classList.add("is-you");

      result.textContent = "";
      var link = document.createElement("a");
      link.href = "#" + winner;
      link.textContent = people[winner][0];
      result.append("You are ", link, ".");
      var small = document.createElement("small");
      small.textContent = split
        ? "Three different answers. When in doubt, ship."
        : people[winner][1];
      result.append(small);
    });
  }
})();
