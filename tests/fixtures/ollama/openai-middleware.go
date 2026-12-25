package middleware

type ChatWriter struct{}

func (w *ChatWriter) writeResponse(chatResponse api.ChatResponse) {
	if chatResponse.Done {
		finishChunk := openai.FinishChunk(w.id, chatResponse, w.toolCallSent)
		if w.streamOptions != nil && w.streamOptions.IncludeUsage {
			u := openai.ToUsage(chatResponse)
			finishChunk.Usage = &u
			finishChunk.Timings = openai.ToTimings(chatResponse.Metrics)
			finishChunk.Choices = []openai.ChunkChoice{}
			d, err := json.Marshal(finishChunk)
			if err != nil {
				return 0, err
			}
			_, err = w.ResponseWriter.Write([]byte(fmt.Sprintf("data: %s\n\n", d)))
		}
	}
}

type CompleteWriter struct{}

func (w *CompleteWriter) writeResponse(generateResponse api.GenerateResponse) {
	if generateResponse.Done {
		if w.streamOptions != nil && w.streamOptions.IncludeUsage {
			u := openai.ToUsageGenerate(generateResponse)
			c.Usage = &u
			c.Timings = openai.ToTimings(generateResponse.Metrics)
			c.Choices = []openai.CompleteChunkChoice{}
			d, err := json.Marshal(c)
			if err != nil {
				return 0, err
			}
			_, err = w.ResponseWriter.Write([]byte(fmt.Sprintf("data: %s\n\n", d)))
		}
	}
}

type ResponsesWriter struct{}

func (w *ResponsesWriter) writeResponse(chatResponse api.ChatResponse) {
	w.ResponseWriter.Header().Set("Content-Type", "text/event-stream")
	w.converter = openai.NewResponsesStreamConverter(responseID, itemID, model, request)
	response := openai.ToResponse(model, responseID, itemID, chatResponse, request)
}
