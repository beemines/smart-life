package com.bee.smartlife.controller;

import com.bee.smartlife.dto.Result;
import com.bee.smartlife.security.PublicRead;
import jakarta.annotation.Resource;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;
import java.util.Map;

/**
 * 商户网友评价与探店笔记评论查询接口（支持精选前 N 条带图评价）
 */
@RestController
@RequestMapping("/blog-comments")
public class BlogCommentsController {

    @Resource
    private JdbcTemplate jdbc;

    @GetMapping("/shop/{shopId}")
    @PublicRead
    public Result queryShopReviews(
            @PathVariable("shopId") Long shopId,
            @RequestParam(value = "limit", defaultValue = "5") Integer limit) {
        int size = Math.max(1, Math.min(limit == null ? 5 : limit, 20));
        List<Map<String, Object>> rows = jdbc.queryForList(
                "SELECT r.id, r.shop_id AS shopId, r.user_id AS userId, " +
                "u.nick_name AS nickName, u.icon AS icon, " +
                "r.rating, r.content, r.images, r.liked, r.create_time AS createTime " +
                "FROM tb_shop_review r " +
                "LEFT JOIN tb_user u ON r.user_id = u.id " +
                "WHERE r.shop_id = ? " +
                "ORDER BY r.liked DESC, r.id DESC " +
                "LIMIT ?",
                shopId, size);
        return Result.ok(rows);
    }

    @GetMapping("/blog/{blogId}")
    @PublicRead
    public Result queryBlogComments(
            @PathVariable("blogId") Long blogId,
            @RequestParam(value = "limit", defaultValue = "5") Integer limit) {
        int size = Math.max(1, Math.min(limit == null ? 5 : limit, 20));
        List<Map<String, Object>> rows = jdbc.queryForList(
                "SELECT c.id, c.blog_id AS blogId, c.user_id AS userId, " +
                "u.nick_name AS nickName, u.icon AS icon, " +
                "c.content, c.images, c.liked, c.create_time AS createTime " +
                "FROM tb_blog_comments c " +
                "LEFT JOIN tb_user u ON c.user_id = u.id " +
                "WHERE c.blog_id = ? AND (c.status IS NULL OR c.status = 0) " +
                "ORDER BY c.liked DESC, c.id DESC " +
                "LIMIT ?",
                blogId, size);
        return Result.ok(rows);
    }
}
