package openai

type PromptTokensDetails struct {
	CachedTokens int `json:"cached_tokens"`
}

type Usage struct {
	PromptTokens        int                  `json:"prompt_tokens"`
	PromptTokensDetails *PromptTokensDetails `json:"prompt_tokens_details,omitempty"`
	CompletionTokens    int                  `json:"completion_tokens"`
}

func ToUsage(r api.ChatResponse) Usage {
	usage := Usage{PromptTokens: r.Metrics.PromptEvalCount, CompletionTokens: r.Metrics.EvalCount}
	if r.Metrics.PromptEvalCachedCount != nil {
		usage.PromptTokensDetails = &PromptTokensDetails{CachedTokens: *r.Metrics.PromptEvalCachedCount}
	}
	return usage
}

func ToUsageGenerate(r api.GenerateResponse) Usage {
	usage := Usage{PromptTokens: r.Metrics.PromptEvalCount, CompletionTokens: r.Metrics.EvalCount}
	if r.Metrics.PromptEvalCachedCount != nil {
		usage.PromptTokensDetails = &PromptTokensDetails{CachedTokens: *r.Metrics.PromptEvalCachedCount}
	}
	return usage
}

type ChatCompletionChunk struct {
	Id                string        `json:"id"`
	Object            string        `json:"object"`
	Created           int64         `json:"created"`
	Model             string        `json:"model"`
	SystemFingerprint string        `json:"system_fingerprint"`
	Choices           []ChunkChoice `json:"choices"`
	Usage             *Usage        `json:"usage,omitempty"`
	Timings           *Timings      `json:"timings,omitempty"`
}

type CompletionChunk struct {
	Id                string                `json:"id"`
	Object            string                `json:"object"`
	Created           int64                 `json:"created"`
	Choices           []CompleteChunkChoice `json:"choices"`
	Model             string                `json:"model"`
	SystemFingerprint string                `json:"system_fingerprint"`
	Usage             *Usage                `json:"usage,omitempty"`
	Timings           *Timings              `json:"timings,omitempty"`
}
