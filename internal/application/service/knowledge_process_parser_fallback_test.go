package service

import (
	"errors"
	"fmt"
	"testing"

	"github.com/stretchr/testify/require"
)

// 第 93 轮：云端解析引擎凭据失效时的降级判定。
//
// 生产事故：发票管理上传「2026.11油费发票」→ MinerU Cloud 返回
// `API status 401: {"msgCode":"A0211","msg":"user token expired"}`，
// 整条解析链直接 failed。这里锁死「什么错误才降级」的边界。
func TestShouldFallbackParserOnAuthError(t *testing.T) {
	authErr := fmt.Errorf("MinerU Cloud apply upload URLs: %w", errors.New(
		`API status 401: {"traceId":"4691ea69eba3","msgCode":"A0211","msg":"user token expired","data":null,"success":false,"total":0}`))

	require.True(t, shouldFallbackParserOnAuthError(authErr, "mineru_cloud", true, false),
		"云端凭据过期 + 有本地 docreader → 必须降级")
	require.True(t, shouldFallbackParserOnAuthError(authErr, "paddleocr_vl_cloud", true, false))

	// 不降级的边界
	require.False(t, shouldFallbackParserOnAuthError(nil, "mineru_cloud", true, false), "无错误")
	require.False(t, shouldFallbackParserOnAuthError(authErr, "mineru_cloud", false, false), "没有 docreader 可退")
	require.False(t, shouldFallbackParserOnAuthError(authErr, "builtin", true, false), "已经是本地引擎")
	require.False(t, shouldFallbackParserOnAuthError(authErr, "mineru_cloud", true, true), "URL 解析不走 docreader")
	require.False(t, shouldFallbackParserOnAuthError(errors.New("API status 500: internal error"), "mineru_cloud", true, false),
		"服务端 5xx 不是凭据问题，保持重试语义")
	require.False(t, shouldFallbackParserOnAuthError(errors.New("context deadline exceeded"), "mineru_cloud", true, false),
		"超时不降级")
	require.False(t, shouldFallbackParserOnAuthError(errors.New("DOCREADER_PARSE_FAILED: no text extracted"), "mineru_cloud", true, false))
}
