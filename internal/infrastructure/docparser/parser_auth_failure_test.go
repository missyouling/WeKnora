package docparser

import (
	"errors"
	"fmt"
	"testing"

	"github.com/stretchr/testify/require"
)

// 生产事故原文（2026.11 油费发票）：MinerU 云 token 过期导致 401 A0211。
func TestIsParserAuthFailure(t *testing.T) {
	real := fmt.Errorf("MinerU Cloud apply upload URLs: %w", errors.New(
		`API status 401: {"traceId":"4691ea69eba3","msgCode":"A0211","msg":"user token expired","data":null,"success":false,"total":0}`))
	require.True(t, IsParserAuthFailure(real), "401 + A0211 + token expired 必须识别为凭据失效")

	cases := []string{
		"API status 401 Unauthorized",
		"mineru cloud: user token expired",
		"paddleocr vl cloud: invalid token",
		"AI Studio: unauthorized",
		"api key is invalid",
	}
	for _, c := range cases {
		require.True(t, IsParserAuthFailure(errors.New(c)), c)
	}

	notAuth := []string{
		"qpdf: PDF page inspection: exit status 2",
		"MinerU Cloud poll: context deadline exceeded",
		"DOCREADER_PARSE_FAILED: no text extracted",
		"API status 500: internal error",
		"API request failed with status 429: rate limit",
	}
	for _, c := range notAuth {
		require.False(t, IsParserAuthFailure(errors.New(c)), c)
	}

	require.False(t, IsParserAuthFailure(nil))
}
