//go:build !embed_dist

package webui

import "io/fs"

// DistFS returns nil unless built with `-tags embed_dist`.
func DistFS() fs.FS {
	return nil
}
