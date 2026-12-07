package middleware

import "net/http"

// writesTo reports whether a request with this method changes state, for
// refusing writes to a tenant or project that is being deleted. DELETE is
// allowed: repeating the delete, or deleting what is left, is harmless.
func writesTo(method string) bool {
	switch method {
	case http.MethodGet, http.MethodHead, http.MethodOptions, http.MethodDelete:
		return false
	}
	return true
}
