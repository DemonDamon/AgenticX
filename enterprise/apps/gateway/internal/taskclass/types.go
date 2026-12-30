package taskclass

// Category is the task scene label consumed later by virtual-model routing.
type Category string

const (
	CategoryCoding  Category = "coding"
	CategoryData    Category = "data"
	CategoryChat    Category = "chat"
	CategoryWriting Category = "writing"
	CategoryOther   Category = "other"
)

// Complexity is the coarse difficulty of the request.
type Complexity string

const (
	ComplexitySimple  Complexity = "simple"
	ComplexityComplex Complexity = "complex"
)

const (
	SourceRule  = "rule"
	SourceModel = "model"
)

// Result is the classifier output. Confidence is always clamped to [0, 1].
type Result struct {
	Category   Category
	Complexity Complexity
	Confidence float64
	Source     string
}

func clampConfidence(v float64) float64 {
	if v < 0 {
		return 0
	}
	if v > 1 {
		return 1
	}
	return v
}

func validCategory(v Category) bool {
	switch v {
	case CategoryCoding, CategoryData, CategoryChat, CategoryWriting, CategoryOther:
		return true
	default:
		return false
	}
}

func validComplexity(v Complexity) bool {
	switch v {
	case ComplexitySimple, ComplexityComplex:
		return true
	default:
		return false
	}
}
