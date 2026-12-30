package taskclass

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/agenticx/enterprise/gateway/internal/openai"
)

type corpusSample struct {
	ID         string                       `json:"id"`
	Lang       string                       `json:"lang"`
	Category   Category                     `json:"category"`
	Complexity Complexity                   `json:"complexity"`
	Request    openai.ChatCompletionRequest `json:"request"`
}

func loadCorpus(t *testing.T) []corpusSample {
	t.Helper()
	path := filepath.Join("testdata", "samples.json")
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read corpus: %v", err)
	}
	var samples []corpusSample
	if err := json.Unmarshal(raw, &samples); err != nil {
		t.Fatalf("parse corpus: %v", err)
	}
	return samples
}

func TestCorpusCoverage(t *testing.T) {
	samples := loadCorpus(t)
	if len(samples) < 30 {
		t.Fatalf("corpus size = %d, want >= 30", len(samples))
	}
	cats := map[Category]int{}
	cmplx := map[Complexity]int{}
	langs := map[string]int{}
	for _, sample := range samples {
		cats[sample.Category]++
		cmplx[sample.Complexity]++
		langs[sample.Lang]++
	}
	for _, cat := range []Category{CategoryCoding, CategoryData, CategoryChat, CategoryWriting, CategoryOther} {
		if cats[cat] == 0 {
			t.Fatalf("corpus missing category %s", cat)
		}
	}
	for _, level := range []Complexity{ComplexitySimple, ComplexityComplex} {
		if cmplx[level] == 0 {
			t.Fatalf("corpus missing complexity %s", level)
		}
	}
	if langs["zh"] == 0 || langs["en"] == 0 {
		t.Fatalf("corpus langs = %#v, want both zh and en", langs)
	}
}

func TestCorpusAccuracyAndConfusionMatrix(t *testing.T) {
	samples := loadCorpus(t)
	clf := RulesClassifier{}
	catLabels := []Category{CategoryCoding, CategoryData, CategoryChat, CategoryWriting, CategoryOther}
	cpxLabels := []Complexity{ComplexitySimple, ComplexityComplex}
	catMatrix := map[Category]map[Category]int{}
	cpxMatrix := map[Complexity]map[Complexity]int{}
	for _, gold := range catLabels {
		catMatrix[gold] = map[Category]int{}
	}
	for _, gold := range cpxLabels {
		cpxMatrix[gold] = map[Complexity]int{}
	}

	catHit, cpxHit := 0, 0
	for _, sample := range samples {
		got := clf.Classify(sample.Request)
		catMatrix[sample.Category][got.Category]++
		cpxMatrix[sample.Complexity][got.Complexity]++
		if got.Category == sample.Category {
			catHit++
		}
		if got.Complexity == sample.Complexity {
			cpxHit++
		}
	}

	n := float64(len(samples))
	catAcc := float64(catHit) / n
	cpxAcc := float64(cpxHit) / n
	t.Logf("corpus size = %d", len(samples))
	t.Logf("category accuracy = %.4f (%d/%d)", catAcc, catHit, len(samples))
	t.Logf("complexity accuracy = %.4f (%d/%d)", cpxAcc, cpxHit, len(samples))
	t.Logf("category confusion matrix (rows=gold, cols=pred):\n%s", formatCategoryMatrix(catLabels, catMatrix))
	t.Logf("complexity confusion matrix (rows=gold, cols=pred):\n%s", formatComplexityMatrix(cpxLabels, cpxMatrix))

	if catAcc < 0.85 {
		t.Fatalf("category accuracy %.4f < 0.85", catAcc)
	}
	if cpxAcc < 0.75 {
		t.Fatalf("complexity accuracy %.4f < 0.75", cpxAcc)
	}
}

func formatCategoryMatrix(labels []Category, matrix map[Category]map[Category]int) string {
	var b strings.Builder
	b.WriteString(fmt.Sprintf("%-10s", "gold\\pred"))
	for _, pred := range labels {
		b.WriteString(fmt.Sprintf(" %8s", pred))
	}
	b.WriteByte('\n')
	for _, gold := range labels {
		b.WriteString(fmt.Sprintf("%-10s", gold))
		for _, pred := range labels {
			b.WriteString(fmt.Sprintf(" %8d", matrix[gold][pred]))
		}
		b.WriteByte('\n')
	}
	return b.String()
}

func formatComplexityMatrix(labels []Complexity, matrix map[Complexity]map[Complexity]int) string {
	var b strings.Builder
	b.WriteString(fmt.Sprintf("%-10s", "gold\\pred"))
	for _, pred := range labels {
		b.WriteString(fmt.Sprintf(" %8s", pred))
	}
	b.WriteByte('\n')
	for _, gold := range labels {
		b.WriteString(fmt.Sprintf("%-10s", gold))
		for _, pred := range labels {
			b.WriteString(fmt.Sprintf(" %8d", matrix[gold][pred]))
		}
		b.WriteByte('\n')
	}
	return b.String()
}
