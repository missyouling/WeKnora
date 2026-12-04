package docparser

import "strings"

// parserAuthFailureMarkers 云端解析引擎「凭据失效」的报文特征（小写匹配）。
//
// 为什么单独识别这一类错误：它不是网络抖动，重试多少次都一样失败，
// 但换成本地 docreader 立刻就能解析成功。生产事故（2026.11 油费发票）的原始报文：
//
//	MinerU Cloud apply upload URLs: API status 401:
//	{"traceId":"…","msgCode":"A0211","msg":"user token expired",…}
var parserAuthFailureMarkers = []string{
	"status 401",
	"msgcode\":\"a0211",
	"a0211",
	"token expired",
	"invalid token",
	"unauthorized",
	"invalid api key",
	"api key is invalid",
	"api key is not configured",
}

// IsParserAuthFailure 判断解析器错误是否属于「云端引擎凭据/鉴权失效」。
//
// 调用方据此做一次性降级（换 builtin docreader），避免一份凭据过期就让整条
// 上传—解析—提取链路永久 500。
func IsParserAuthFailure(err error) bool {
	if err == nil {
		return false
	}
	msg := strings.ToLower(err.Error())
	for _, marker := range parserAuthFailureMarkers {
		if strings.Contains(msg, marker) {
			return true
		}
	}
	return false
}
